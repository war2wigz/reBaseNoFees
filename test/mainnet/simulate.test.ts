import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Connection, PublicKey } from "@solana/web3.js";
import { checkPlan, preparePlan, type Settings } from "../../src/actions.js";
import { FARM, ROUTER_PAYLOAD_SHA256 } from "../../src/constants.js";
import { fetchSnapshot } from "../../src/snapshot.js";
import { verifyDeployment, verifyRouterBytecode } from "../../src/verify.js";

// Read-only checks against Solana mainnet. Nothing is signed or sent: every
// action is built for a wallet that really is staked and run in simulation.
// Set TEST_WALLET to choose the wallet, RPC_URL to choose the node.

const connection = new Connection(process.env.RPC_URL || "https://api.mainnet-beta.solana.com", "confirmed");
const settings: Settings = {
  slippageBps: 100,
  maxSwapCostBps: 1_000,
  priorityMicroLamports: 0,
  reserveLamports: 10_000_000n,
  serviceFee: null,
};
let wallet: PublicKey;

async function findStaker(): Promise<PublicKey> {
  if (process.env.TEST_WALLET) {
    return new PublicKey(process.env.TEST_WALLET);
  }
  const recent = await connection.getSignaturesForAddress(FARM, { limit: 25 });
  for (const { signature, err } of recent) {
    if (err) continue;
    const transaction = await connection.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0 });
    const payer = transaction?.transaction.message.accountKeys[0]?.pubkey;
    if (!payer) continue;
    const snapshot = await fetchSnapshot(connection, payer).catch(() => null);
    if (snapshot && snapshot.staked > 0n && snapshot.pending > 1_000n && snapshot.walletLamports > 20_000_000n) {
      return payer;
    }
  }
  throw new Error("No staked wallet found in recent farm activity. Set TEST_WALLET");
}

before(async () => {
  wallet = await findStaker();
});

test("the live deployment matches the pinned release", async () => {
  await verifyDeployment(connection);
  assert.equal(await verifyRouterBytecode(connection), ROUTER_PAYLOAD_SHA256);
});

for (const action of ["harvest", "compound", "withdraw"] as const) {
  test(`${action} simulates cleanly for a live staker`, async () => {
    const plan = await preparePlan(connection, wallet, action, settings);
    const checked = await checkPlan(connection, plan);
    assert.ok(checked.unitsConsumed > 0 && checked.unitsConsumed < 400_000);
  });
}

test("a 0% deposit simulates cleanly for a live staker", async () => {
  const plan = await preparePlan(connection, wallet, "deposit", settings, 5_000_000n);
  const checked = await checkPlan(connection, plan);
  assert.equal(checked.stakedAfter, plan.snapshot.staked + 5_000_000n);
});
