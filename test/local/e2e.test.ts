import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Connection, Keypair, LAMPORTS_PER_SOL, type PublicKey } from "@solana/web3.js";
import {
  checkPlan,
  preparePlan,
  sendPlan,
  type Action,
  type Plan,
  type Settings,
} from "../../src/actions.js";
import { FEE_WALLET, MAINNET_GENESIS_HASH } from "../../src/constants.js";
import { stakeAddress } from "../../src/farm.js";
import { fetchSnapshot, type Snapshot } from "../../src/snapshot.js";

// Signs and lands real transactions against the mainnet router and pool
// bytecode on a local validator. Start it first: scripts/local-validator.sh

const connection = new Connection(process.env.LOCAL_RPC_URL ?? "http://127.0.0.1:8899", "confirmed");
const signer = Keypair.generate();
const operator = Keypair.generate();
const SOL = 1_000_000_000n;

const settings: Settings = {
  slippageBps: 100,
  maxSwapCostBps: 500,
  priorityMicroLamports: 1_000,
  reserveLamports: 10_000_000n,
  serviceFee: null,
};
const withServiceFee: Settings = { ...settings, serviceFee: { bps: 100, wallet: operator.publicKey } };

const balance = async (key: PublicKey) => BigInt(await connection.getBalance(key, "confirmed"));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fund(key: PublicKey, sol: number): Promise<void> {
  await connection.requestAirdrop(key, sol * LAMPORTS_PER_SOL);
  for (let attempt = 0; attempt < 60 && (await balance(key)) === 0n; attempt++) {
    await sleep(500);
  }
  assert.ok((await balance(key)) > 0n, "airdrop did not arrive");
}

async function run(
  action: Action,
  amount?: bigint | "max",
  using: Settings = settings,
  as: Keypair = signer,
): Promise<{ plan: Plan; after: Snapshot; protocolFeePaid: bigint }> {
  const feeWalletBefore = await balance(FEE_WALLET);
  const plan = await preparePlan(connection, as.publicKey, action, using, amount);
  const checked = await checkPlan(connection, plan);
  await sendPlan(connection, as, checked, using);
  const after = await fetchSnapshot(connection, as.publicKey);
  return { plan, after, protocolFeePaid: (await balance(FEE_WALLET)) - feeWalletBefore };
}

async function waitForRewards(minimum: bigint, wallet: PublicKey = signer.publicKey): Promise<Snapshot> {
  for (;;) {
    const snapshot = await fetchSnapshot(connection, wallet);
    if (snapshot.pending >= minimum) {
      return snapshot;
    }
    await sleep(2_000);
  }
}

before(async () => {
  assert.notEqual(await connection.getGenesisHash(), MAINNET_GENESIS_HASH, "refusing to run against mainnet");
  await fund(signer.publicKey, 100);
  // A system account must be rent-exempt before it can receive a small fee.
  await fund(operator.publicKey, 1);
});

test("first deposit stakes every lamport and pays the protocol nothing", async () => {
  const walletBefore = await balance(signer.publicKey);
  const { plan, after, protocolFeePaid } = await run("deposit", 10n * SOL);
  assert.equal(after.staked, 10n * SOL);
  assert.equal(protocolFeePaid, 0n);
  assert.equal(plan.stakedAfter, after.staked);
  const spent = walletBefore - after.walletLamports;
  assert.ok(spent >= 10n * SOL + after.stakeRent && spent < 10n * SOL + after.stakeRent + 100_000n);
});

test("top-up adds to the existing stake at 0%", async () => {
  const { after, protocolFeePaid } = await run("deposit", 5n * SOL);
  assert.equal(after.staked, 15n * SOL);
  assert.equal(protocolFeePaid, 0n);
});

test("harvest pays out rewards and leaves the stake untouched", async () => {
  const before = await waitForRewards(500n);
  const { plan, after, protocolFeePaid } = await run("harvest");
  const collected = after.rebaseBalance - before.rebaseBalance;
  assert.equal(after.staked, 15n * SOL);
  assert.equal(protocolFeePaid, 0n);
  assert.ok(after.rebaseAccountExists);
  // The preview is a floor: the program pays at least that, plus what
  // accrued in the seconds before the transaction landed.
  assert.ok(collected >= plan.snapshot.pending, `collected ${collected} < preview ${plan.snapshot.pending}`);
  assert.ok(collected <= plan.snapshot.pending + 60n * (after.dailyRewards / 86_400n + 1n));
  assert.ok(after.pending < collected);
});

test("compound sells the rewards and stakes the proceeds in one transaction", async () => {
  const before = await waitForRewards(500n);
  const { plan, after, protocolFeePaid } = await run("compound");
  assert.equal(after.staked, plan.stakedAfter);
  assert.ok(after.staked > before.staked);
  assert.equal(protocolFeePaid, 0n);
  // Only freshly minted rewards were sold. What the wallet held before stays.
  assert.ok(after.rebaseBalance >= before.rebaseBalance);
  // Apart from network fees the wallet's SOL is unchanged or higher.
  assert.ok(after.walletLamports >= before.walletLamports - 100_000n);
});

test("an enabled service fee goes to the operator and is taken from the amount", async () => {
  const operatorBefore = await balance(operator.publicKey);
  const walletBefore = await balance(signer.publicKey);
  const { after, protocolFeePaid } = await run("deposit", 2n * SOL, withServiceFee);
  assert.equal((await balance(operator.publicKey)) - operatorBefore, 20_000_000n);
  assert.equal(protocolFeePaid, 0n);
  const spent = walletBefore - after.walletLamports;
  assert.ok(spent >= 2n * SOL && spent < 2n * SOL + 100_000n);

  await waitForRewards(500n);
  const operatorMid = await balance(operator.publicKey);
  const compounded = await run("compound", undefined, withServiceFee);
  assert.equal((await balance(operator.publicKey)) - operatorMid, compounded.plan.serviceFeeLamports);
  assert.ok(compounded.plan.serviceFeeLamports > 0n);
  assert.equal(compounded.after.staked, compounded.plan.stakedAfter);
});

test("deposit max leaves exactly the reserve for a later exit", async () => {
  const { after, protocolFeePaid } = await run("deposit", "max");
  assert.equal(protocolFeePaid, 0n);
  assert.ok(after.walletLamports <= settings.reserveLamports);
  assert.ok(after.walletLamports > settings.reserveLamports - 100_000n);
});

test("withdraw returns the whole stake and the rewards", async () => {
  const before = await waitForRewards(500n);
  const { after, protocolFeePaid } = await run("withdraw");
  assert.equal(after.staked, 0n);
  assert.equal(protocolFeePaid, 0n);
  assert.ok(after.rebaseBalance >= before.rebaseBalance + before.pending);
  const returned = after.walletLamports - before.walletLamports;
  assert.ok(returned <= before.staked && returned > before.staked - 100_000n);
});

test("compound works for a wallet that has never held reBase", async () => {
  const fresh = Keypair.generate();
  await fund(fresh.publicKey, 50);
  await run("deposit", 40n * SOL, settings, fresh);
  const before = await waitForRewards(500n, fresh.publicKey);
  assert.equal(before.rebaseAccountExists, false);
  const { plan, after, protocolFeePaid } = await run("compound", undefined, settings, fresh);
  assert.equal(after.staked, plan.stakedAfter);
  assert.ok(after.staked > 40n * SOL);
  assert.ok(after.rebaseAccountExists);
  assert.equal(protocolFeePaid, 0n);
});

test("a first deposit still works when someone pre-funded the stake address", async () => {
  const fresh = Keypair.generate();
  await fund(fresh.publicKey, 5);
  await fund(stakeAddress(fresh.publicKey), 1);
  const before = await fetchSnapshot(connection, fresh.publicKey);
  assert.equal(before.stake, null);
  const { after, protocolFeePaid } = await run("deposit", 2n * SOL, settings, fresh);
  assert.equal(after.staked, 2n * SOL);
  assert.equal(protocolFeePaid, 0n);
});
