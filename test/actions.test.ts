import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Keypair,
  PublicKey,
  SystemInstruction,
  SystemProgram,
  type Connection,
  type TransactionInstruction,
  type VersionedTransaction,
} from "@solana/web3.js";
import {
  checkPlan,
  NothingToDo,
  planCompound,
  planDeposit,
  planHarvest,
  planWithdraw,
  sendPlan,
  type Settings,
} from "../src/actions.js";
import { readU64, u64Bytes } from "../src/bytes.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  DAMM_PROGRAM_ID,
  REBASE_MINT,
  ROUTER_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from "../src/constants.js";
import { stakeAddress } from "../src/farm.js";
import type { Snapshot } from "../src/snapshot.js";
import { associatedTokenAddress } from "../src/token.js";
import { SimulationError } from "../src/transaction.js";

const WALLET = new PublicKey("2ziSEpfychFYof9DFYBMg4iCcDegAFaKj6TzzATUkGPm");
const SERVICE = new PublicKey("5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9");
const SOL = 1_000_000_000n;
const STAKE_RENT = 455_775n;
const TOKEN_RENT = 754_475n;
const ALLOWANCE = 1_000_000n;

const settings = (overrides: Partial<Settings> = {}): Settings => ({
  slippageBps: 100,
  maxSwapCostBps: 500,
  priorityMicroLamports: 0,
  reserveLamports: 10_000_000n,
  serviceFee: null,
  ...overrides,
});

const snapshot = (overrides: Partial<Snapshot> = {}): Snapshot => {
  const staked = overrides.staked ?? 50n * SOL;
  return {
    wallet: WALLET,
    slot: 1_000,
    unixTime: 1_798_500_000n,
    farm: { total: 9_000n * SOL, last: 0n, index: 0n, issued: 0n, remainder: 0n, supply: 0n, peak: 0n, claimed: 0n },
    stakeAccount: stakeAddress(WALLET),
    stake: staked > 0n ? { balance: staked, checkpoint: 0n, unpaid: 0n } : null,
    staked,
    pending: 12_000_000n,
    dailyRewards: 0n,
    walletLamports: 2n * SOL,
    rebaseAccount: associatedTokenAddress(WALLET, REBASE_MINT),
    rebaseAccountExists: true,
    rebaseBalance: 40_000n,
    spotLamportsPerRebase: 30_000_000n,
    stakeRent: STAKE_RENT,
    tokenAccountRent: TOKEN_RENT,
    ...overrides,
  };
};

const programs = (instructions: TransactionInstruction[]) =>
  instructions.map((instruction) => instruction.programId.toBase58());
const depositGross = (instruction: TransactionInstruction) => readU64(instruction.data, 1);
const depositFeeBps = (instruction: TransactionInstruction) => instruction.data.readUInt16LE(9);

function tokenAccountData(mint: PublicKey, amount: bigint): string {
  const data = new Uint8Array(165);
  data.set(mint.toBytes(), 0);
  data.set(WALLET.toBytes(), 32);
  data.set(u64Bytes(amount), 64);
  data[108] = 1;
  return Buffer.from(data).toString("base64");
}

function stakeAccountData(balance: bigint): string {
  const data = new Uint8Array(49);
  data.set([2, ...u64Bytes(balance)], 0);
  return Buffer.from(data).toString("base64");
}

interface FakeAccount {
  lamports: number;
  data: [string, string];
}
const account = (data: string, lamports = 1): FakeAccount => ({ lamports, data: [data, "base64"] });

/** A connection whose simulations return whatever the test scripts, in order. */
function fakeConnection(responses: { err?: unknown; accounts: (FakeAccount | null)[] }[]) {
  const simulated: VersionedTransaction[] = [];
  const connection = {
    simulateTransaction: async (transaction: VersionedTransaction) => {
      simulated.push(transaction);
      const response = responses.shift();
      assert.ok(response, "unexpected extra simulation");
      return {
        context: { slot: 1_000 },
        value: { err: response.err ?? null, logs: ["log"], unitsConsumed: 60_000, accounts: response.accounts },
      };
    },
  } as unknown as Connection;
  return { connection, simulated };
}

test("deposit stakes the full amount at 0 bps", () => {
  const plan = planDeposit(snapshot({ walletLamports: 5n * SOL }), 3n * SOL, settings());
  assert.equal(plan.instructions.length, 1);
  assert.equal(depositGross(plan.instructions[0]!), 3n * SOL);
  assert.equal(depositFeeBps(plan.instructions[0]!), 0);
  assert.equal(plan.stakedAfter, 53n * SOL);
  assert.equal(plan.serviceFeeLamports, 0n);
  assert.equal(plan.minLamportsAfter, 5n * SOL - 3n * SOL - ALLOWANCE);
});

test("deposit refuses to dip into the exit reserve", () => {
  assert.throws(() => planDeposit(snapshot(), 2n * SOL, settings()), /needs 2\.01 SOL/);
  assert.doesNotThrow(() => planDeposit(snapshot(), 2n * SOL - 10_000_000n, settings()));
});

test("deposit max keeps the reserve, and the rent for a first stake account", () => {
  const existing = planDeposit(snapshot({ walletLamports: 5n * SOL }), "max", settings());
  assert.equal(depositGross(existing.instructions[0]!), 5n * SOL - 10_000_000n);

  const first = planDeposit(snapshot({ staked: 0n, walletLamports: 5n * SOL }), "max", settings());
  assert.equal(depositGross(first.instructions[0]!), 5n * SOL - 10_000_000n - STAKE_RENT);
  assert.equal(first.stakedAfter, 5n * SOL - 10_000_000n - STAKE_RENT);
  assert.equal(first.minLamportsAfter, 10_000_000n - ALLOWANCE);

  assert.throws(() => planDeposit(snapshot({ walletLamports: 10_000_000n }), "max", settings()), /Nothing to deposit/);
});

test("a configured service fee is split out of the deposit, never added on top", () => {
  const plan = planDeposit(snapshot({ walletLamports: 20n * SOL }), 10n * SOL, settings({ serviceFee: { bps: 100, wallet: SERVICE } }));
  const [deposit, transfer] = plan.instructions;
  assert.equal(plan.instructions.length, 2);
  assert.equal(depositGross(deposit!), 9_900_000_000n);
  const decoded = SystemInstruction.decodeTransfer(transfer!);
  assert.ok(decoded.fromPubkey.equals(WALLET) && decoded.toPubkey.equals(SERVICE));
  assert.equal(decoded.lamports, 100_000_000n);
  assert.equal(plan.serviceFeeLamports, 100_000_000n);
  assert.equal(depositGross(deposit!) + plan.serviceFeeLamports, 10n * SOL);
  assert.ok(plan.summary.some(([label, value]) => label === "Service fee" && value.includes(SERVICE.toBase58())));
});

test("a service fee above the hard cap is rejected", () => {
  const greedy = settings({ serviceFee: { bps: 101, wallet: SERVICE } });
  assert.throws(() => planDeposit(snapshot(), SOL, greedy), /Service fee/);
});

test("withdraw opens the reward account first and exits in full", () => {
  const plan = planWithdraw(snapshot());
  assert.deepEqual(programs(plan.instructions), [ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), ROUTER_PROGRAM_ID.toBase58()]);
  assert.equal(plan.instructions[1]!.data.toString("hex"), "0b");
  assert.equal(plan.stakedAfter, 0n);
  assert.equal(plan.minRebaseAfter, 12_040_000n);
  assert.equal(plan.minLamportsAfter, 2n * SOL + 50n * SOL - ALLOWANCE);
  assert.throws(() => planWithdraw(snapshot({ staked: 0n })), NothingToDo);
});

test("harvest re-stakes exactly the principal at 0 bps", () => {
  const plan = planHarvest(snapshot());
  assert.deepEqual(programs(plan.instructions), [
    ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
    ROUTER_PROGRAM_ID.toBase58(),
    ROUTER_PROGRAM_ID.toBase58(),
  ]);
  assert.equal(plan.instructions[1]!.data.toString("hex"), "0b");
  assert.equal(depositGross(plan.instructions[2]!), 50n * SOL);
  assert.equal(depositFeeBps(plan.instructions[2]!), 0);
  assert.equal(plan.stakedAfter, 50n * SOL);
  assert.equal(plan.minRebaseAfter, 12_040_000n);
  assert.equal(plan.minLamportsAfter, 2n * SOL - ALLOWANCE);
});

test("harvest accounts for the rent of a missing reward account", () => {
  const plan = planHarvest(snapshot({ rebaseAccountExists: false, rebaseBalance: 0n }));
  assert.equal(plan.minLamportsAfter, 2n * SOL - TOKEN_RENT - ALLOWANCE);
  assert.throws(
    () => planHarvest(snapshot({ rebaseAccountExists: false, walletLamports: TOKEN_RENT })),
    /needs 0\.001754475 SOL/,
  );
});

test("harvest and compound do nothing without stake or rewards", async () => {
  const { connection } = fakeConnection([]);
  assert.throws(() => planHarvest(snapshot({ staked: 0n })), NothingToDo);
  assert.throws(() => planHarvest(snapshot({ pending: 0n })), NothingToDo);
  await assert.rejects(planCompound(connection, snapshot({ staked: 0n }), settings()), NothingToDo);
  await assert.rejects(planCompound(connection, snapshot({ pending: 0n }), settings()), NothingToDo);
});

test("compound sells the accrued rewards and stakes the guaranteed proceeds", async () => {
  // 12 reBase at 0.03 SOL spot is 0.36 SOL. The pool quotes 2% less.
  const quote = 352_800_000n;
  const { connection, simulated } = fakeConnection([{ accounts: [account(tokenAccountData(WSOL_MINT, quote))] }]);
  const plan = await planCompound(connection, snapshot(), settings());

  assert.equal(simulated.length, 1);
  assert.deepEqual(programs(plan.instructions), [
    ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
    ROUTER_PROGRAM_ID.toBase58(),
    SystemProgram.programId.toBase58(),
    TOKEN_PROGRAM_ID.toBase58(),
    DAMM_PROGRAM_ID.toBase58(),
    TOKEN_PROGRAM_ID.toBase58(),
    ROUTER_PROGRAM_ID.toBase58(),
  ]);
  const [, withdraw, create, init, swap, close, deposit] = plan.instructions;
  assert.equal(withdraw!.data.toString("hex"), "0b");

  const minimumOut = quote - quote / 100n;
  assert.equal(readU64(swap!.data, 8), 12_000_000n);
  assert.equal(readU64(swap!.data, 16), minimumOut);
  assert.equal(depositGross(deposit!), 50n * SOL + minimumOut);
  assert.equal(depositFeeBps(deposit!), 0);
  assert.equal(plan.stakedAfter, 50n * SOL + minimumOut);
  assert.equal(plan.minRebaseAfter, 40_000n);
  assert.equal(plan.minLamportsAfter, 2n * SOL - ALLOWANCE);

  // The proceeds land in a throwaway account that is created and closed here.
  const created = SystemInstruction.decodeCreateWithSeed(create!);
  assert.ok(created.basePubkey.equals(WALLET) && created.programId.equals(TOKEN_PROGRAM_ID));
  assert.equal(created.lamports, Number(TOKEN_RENT));
  assert.equal(created.space, 165);
  const temporary = created.newAccountPubkey;
  assert.ok(temporary.equals(await PublicKey.createWithSeed(WALLET, created.seed, TOKEN_PROGRAM_ID)));
  assert.ok(init!.keys[0]!.pubkey.equals(temporary) && init!.keys[1]!.pubkey.equals(WSOL_MINT));
  assert.ok(swap!.keys[3]!.pubkey.equals(temporary));
  assert.ok(close!.keys[0]!.pubkey.equals(temporary) && close!.keys[1]!.pubkey.equals(WALLET));
});

test("compound takes the service fee from the proceeds only", async () => {
  const quote = 352_800_000n;
  const { connection } = fakeConnection([{ accounts: [account(tokenAccountData(WSOL_MINT, quote))] }]);
  const plan = await planCompound(connection, snapshot(), settings({ serviceFee: { bps: 100, wallet: SERVICE } }));
  const minimumOut = quote - quote / 100n;
  const fee = minimumOut / 100n;
  const deposit = plan.instructions[6]!;
  const transfer = SystemInstruction.decodeTransfer(plan.instructions[7]!);
  assert.equal(transfer.lamports, fee);
  assert.ok(transfer.toPubkey.equals(SERVICE));
  assert.equal(depositGross(deposit), 50n * SOL + minimumOut - fee);
  assert.equal(plan.stakedAfter, 50n * SOL + minimumOut - fee);
  assert.equal(plan.serviceFeeLamports, fee);
});

test("compound refuses a swap that costs more than the limit", async () => {
  const quote = 340_000_000n; // 5.55% below the 0.36 SOL spot value
  const { connection } = fakeConnection([{ accounts: [account(tokenAccountData(WSOL_MINT, quote))] }]);
  await assert.rejects(planCompound(connection, snapshot(), settings()), /5\.55% below spot/);
});

test("compound surfaces a failed quote simulation with its logs", async () => {
  const { connection } = fakeConnection([{ err: { InstructionError: [5, { Custom: 6001 }] }, accounts: [null] }]);
  await assert.rejects(planCompound(connection, snapshot(), settings()), (error: unknown) => {
    assert.ok(error instanceof SimulationError);
    assert.deepEqual(error.logs, ["log"]);
    return true;
  });
});

test("a plan passes only when the simulated balances match it", async () => {
  const plan = planHarvest(snapshot());
  const good = [
    account(stakeAccountData(50n * SOL)),
    account(tokenAccountData(REBASE_MINT, 12_040_000n)),
    account("", Number(2n * SOL - 5_000n)),
  ];
  const checked = await checkPlan(fakeConnection([{ accounts: good }]).connection, plan);
  assert.equal(checked.unitsConsumed, 60_000);

  const shortStake = [account(stakeAccountData(50n * SOL - 1n)), good[1]!, good[2]!];
  await assert.rejects(checkPlan(fakeConnection([{ accounts: shortStake }]).connection, plan), /Simulated stake/);

  const shortRewards = [good[0]!, account(tokenAccountData(REBASE_MINT, 12_039_999n)), good[2]!];
  await assert.rejects(checkPlan(fakeConnection([{ accounts: shortRewards }]).connection, plan), /Simulated reBase/);

  const drained = [good[0]!, good[1]!, account("", Number(2n * SOL - ALLOWANCE - 1n))];
  await assert.rejects(checkPlan(fakeConnection([{ accounts: drained }]).connection, plan), /Simulated wallet/);

  const missing = [null, good[1]!, good[2]!];
  await assert.rejects(checkPlan(fakeConnection([{ accounts: missing }]).connection, plan), /Simulated stake/);
});

test("a plan is never signed by a key other than its wallet", async () => {
  const plan = { ...planHarvest(snapshot()), unitsConsumed: 60_000 };
  const { connection } = fakeConnection([]);
  await assert.rejects(sendPlan(connection, Keypair.generate(), plan, settings()), /does not match/);
});
