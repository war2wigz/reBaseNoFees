import { randomBytes } from "node:crypto";
import {
  PublicKey,
  SystemProgram,
  type Connection,
  type Signer,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  MAX_SERVICE_FEE_BPS,
  REBASE_MINT,
  TOKEN_ACCOUNT_BYTES,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from "./constants.js";
import { sellRebaseInstruction } from "./damm.js";
import { decodeStake, depositInstruction, withdrawInstruction } from "./farm.js";
import { fetchSnapshot, type Snapshot } from "./snapshot.js";
import {
  closeAccountInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  decodeTokenAccount,
  initializeAccount3Instruction,
} from "./token.js";
import { signAndSend, simulate } from "./transaction.js";
import { bpsOf, formatRebase, formatSol } from "./units.js";

export type Action = "deposit" | "withdraw" | "harvest" | "compound";

export interface ServiceFee {
  bps: number;
  wallet: PublicKey;
}

export interface Settings {
  /** Largest shortfall against the pool quote the swap may settle at. */
  slippageBps: number;
  /** Refuse to swap when pool fee plus price impact exceeds this, measured against spot. */
  maxSwapCostBps: number;
  priorityMicroLamports: number;
  /** SOL a deposit always leaves in the wallet so it can pay for a later exit. */
  reserveLamports: bigint;
  /** Optional fee for whoever operates this build. Null means none is taken. */
  serviceFee: ServiceFee | null;
}

export interface Plan {
  action: Action;
  snapshot: Snapshot;
  instructions: TransactionInstruction[];
  /** Exact net stake the wallet must hold once the transaction executes. */
  stakedAfter: bigint;
  /** The wallet's reBase balance may not end below this. */
  minRebaseAfter: bigint;
  /** The wallet's SOL balance may not end below this. */
  minLamportsAfter: bigint;
  serviceFeeLamports: bigint;
  summary: [label: string, value: string][];
}

export interface CheckedPlan extends Plan {
  unitsConsumed: number;
}

export class NothingToDo extends Error {
  override name = "NothingToDo";
}

// Covers the base fee, the priority fee and rounding in simulated balances.
const NETWORK_FEE_ALLOWANCE = 1_000_000n;

function validateSettings(settings: Settings): void {
  const fee = settings.serviceFee;
  if (fee && (!Number.isInteger(fee.bps) || fee.bps < 0 || fee.bps > MAX_SERVICE_FEE_BPS)) {
    throw new Error(`Service fee must be 0 to ${MAX_SERVICE_FEE_BPS} basis points`);
  }
  if (!Number.isInteger(settings.slippageBps) || settings.slippageBps < 0 || settings.slippageBps > 2_000) {
    throw new Error("Slippage must be 0 to 2000 basis points");
  }
}

function serviceFeeOn(amount: bigint, settings: Settings): bigint {
  return settings.serviceFee ? bpsOf(amount, settings.serviceFee.bps) : 0n;
}

function serviceFeeInstructions(wallet: PublicKey, fee: bigint, settings: Settings): TransactionInstruction[] {
  if (fee === 0n || !settings.serviceFee) {
    return [];
  }
  return [SystemProgram.transfer({ fromPubkey: wallet, toPubkey: settings.serviceFee.wallet, lamports: fee })];
}

function serviceFeeLine(fee: bigint, settings: Settings): [string, string] {
  return settings.serviceFee && settings.serviceFee.bps > 0
    ? [
        "Service fee",
        `${formatSol(fee)} SOL (${settings.serviceFee.bps / 100}%) to ${settings.serviceFee.wallet.toBase58()}`,
      ]
    : ["Service fee", "none"];
}

function rewardAccountRent(snapshot: Snapshot): bigint {
  return snapshot.rebaseAccountExists ? 0n : snapshot.tokenAccountRent;
}

function requireStake(snapshot: Snapshot): void {
  if (snapshot.staked === 0n) {
    throw new NothingToDo("This wallet has no SOL staked in the farm");
  }
}

function requireFunds(snapshot: Snapshot, needed: bigint, purpose: string): void {
  if (snapshot.walletLamports < needed) {
    throw new Error(
      `The wallet holds ${formatSol(snapshot.walletLamports)} SOL but needs ${formatSol(needed)} SOL ${purpose}`,
    );
  }
}

/** Stake SOL at a 0 bps protocol fee. `amount` is what leaves the wallet, or "max". */
export function planDeposit(snapshot: Snapshot, amount: bigint | "max", settings: Settings): Plan {
  validateSettings(settings);
  const newStakeRent = snapshot.stake ? 0n : snapshot.stakeRent;
  const overhead = newStakeRent + settings.reserveLamports;
  const spend = amount === "max" ? snapshot.walletLamports - overhead : amount;
  if (spend <= 0n) {
    throw new Error(
      `Nothing to deposit after keeping ${formatSol(overhead)} SOL for rent and the exit reserve`,
    );
  }
  requireFunds(snapshot, spend + overhead, "to deposit and keep its exit reserve");

  const fee = serviceFeeOn(spend, settings);
  const staked = spend - fee;
  return {
    action: "deposit",
    snapshot,
    instructions: [
      depositInstruction(snapshot.wallet, staked, 0),
      ...serviceFeeInstructions(snapshot.wallet, fee, settings),
    ],
    stakedAfter: snapshot.staked + staked,
    minRebaseAfter: snapshot.rebaseBalance,
    minLamportsAfter: snapshot.walletLamports - spend - newStakeRent - NETWORK_FEE_ALLOWANCE,
    serviceFeeLamports: fee,
    summary: [
      ["Leaves wallet", `${formatSol(spend)} SOL`],
      ["reBase deposit fee", `0 SOL (the site's 5% would be ${formatSol(bpsOf(spend, 500))} SOL)`],
      serviceFeeLine(fee, settings),
      ["Added to stake", `${formatSol(staked)} SOL`],
      ["Staked after", `${formatSol(snapshot.staked + staked)} SOL`],
    ],
  };
}

/** Full exit: all staked SOL and all accrued reBase return to the wallet. */
export function planWithdraw(snapshot: Snapshot): Plan {
  requireStake(snapshot);
  const rent = rewardAccountRent(snapshot);
  requireFunds(snapshot, rent + NETWORK_FEE_ALLOWANCE, "to open its reBase account and pay network fees");
  return {
    action: "withdraw",
    snapshot,
    instructions: [
      createAssociatedTokenAccountIdempotentInstruction(snapshot.wallet, snapshot.wallet, REBASE_MINT),
      withdrawInstruction(snapshot.wallet, snapshot.rebaseAccount),
    ],
    stakedAfter: 0n,
    minRebaseAfter: snapshot.rebaseBalance + snapshot.pending,
    minLamportsAfter: snapshot.walletLamports + snapshot.staked - rent - NETWORK_FEE_ALLOWANCE,
    serviceFeeLamports: 0n,
    summary: [
      ["SOL returned", `${formatSol(snapshot.staked)} SOL`],
      ["reBase collected", `at least ${formatRebase(snapshot.pending)} reBase`],
      ["Staked after", "0 SOL"],
    ],
  };
}

/**
 * Mode A. Collect rewards while keeping the SOL staked. The program has no
 * claim instruction, so this exits and re-stakes the identical principal at
 * 0 bps inside one atomic transaction. Rewards stay in the wallet as reBase.
 */
export function planHarvest(snapshot: Snapshot): Plan {
  requireStake(snapshot);
  if (snapshot.pending === 0n) {
    throw new NothingToDo("No whole reward unit has accrued yet");
  }
  const rent = rewardAccountRent(snapshot);
  requireFunds(snapshot, rent + NETWORK_FEE_ALLOWANCE, "to open its reBase account and pay network fees");
  return {
    action: "harvest",
    snapshot,
    instructions: [
      createAssociatedTokenAccountIdempotentInstruction(snapshot.wallet, snapshot.wallet, REBASE_MINT),
      withdrawInstruction(snapshot.wallet, snapshot.rebaseAccount),
      depositInstruction(snapshot.wallet, snapshot.staked, 0),
    ],
    stakedAfter: snapshot.staked,
    minRebaseAfter: snapshot.rebaseBalance + snapshot.pending,
    minLamportsAfter: snapshot.walletLamports - rent - NETWORK_FEE_ALLOWANCE,
    serviceFeeLamports: 0n,
    summary: [
      ["reBase collected", `at least ${formatRebase(snapshot.pending)} reBase`],
      ["reBase deposit fee", "0 SOL"],
      ["Staked after", `${formatSol(snapshot.staked)} SOL (unchanged)`],
    ],
  };
}

/**
 * Mode B. Collect rewards, sell them for SOL in the protocol's own pool and
 * stake the proceeds on top of the principal at 0 bps, all in one atomic
 * transaction. Either every step happens or none does.
 */
export async function planCompound(
  connection: Connection,
  snapshot: Snapshot,
  settings: Settings,
): Promise<Plan> {
  validateSettings(settings);
  requireStake(snapshot);
  // Rewards only grow with time, so the amount accrued at the snapshot is
  // never more than what the withdrawal mints. Anything accrued in the few
  // seconds after the snapshot stays in the wallet as reBase.
  const sell = snapshot.pending;
  if (sell === 0n) {
    throw new NothingToDo("No whole reward unit has accrued yet");
  }
  const { wallet } = snapshot;
  const rent = rewardAccountRent(snapshot);
  requireFunds(snapshot, rent + NETWORK_FEE_ALLOWANCE, "to open its reBase account and pay network fees");

  // A one-off wrapped SOL account receives the proceeds and is closed again
  // in the same transaction, so an existing wSOL balance is never touched.
  const seed = randomBytes(8).toString("hex");
  const wsolAccount = await PublicKey.createWithSeed(wallet, seed, TOKEN_PROGRAM_ID);
  const collectAndOpen = [
    createAssociatedTokenAccountIdempotentInstruction(wallet, wallet, REBASE_MINT),
    withdrawInstruction(wallet, snapshot.rebaseAccount),
    SystemProgram.createAccountWithSeed({
      fromPubkey: wallet,
      basePubkey: wallet,
      seed,
      newAccountPubkey: wsolAccount,
      lamports: Number(snapshot.tokenAccountRent),
      space: TOKEN_ACCOUNT_BYTES,
      programId: TOKEN_PROGRAM_ID,
    }),
    initializeAccount3Instruction(wsolAccount, WSOL_MINT, wallet),
  ];
  const sellFor = (minimumOut: bigint) =>
    sellRebaseInstruction({
      wallet,
      rebaseAccount: snapshot.rebaseAccount,
      wsolAccount,
      amountIn: sell,
      minimumOut,
    });

  // Quote by executing the real swap in simulation against live pool state.
  const probe = await simulate(connection, wallet, [...collectAndOpen, sellFor(1n)], {
    inspect: [wsolAccount],
    minContextSlot: snapshot.slot,
  });
  const probed = probe.accounts[0];
  if (!probed) {
    throw new Error("The swap quote returned no output account");
  }
  const quote = decodeTokenAccount(probed.data).amount;
  const spotValue = (sell * snapshot.spotLamportsPerRebase) / 1_000_000n;
  const costBps = spotValue > quote ? Number(((spotValue - quote) * 10_000n) / spotValue) : 0;
  if (costBps > settings.maxSwapCostBps) {
    throw new Error(
      `Selling ${formatRebase(sell)} reBase would return ${formatSol(quote)} SOL, ` +
        `${costBps / 100}% below spot. That exceeds the ${settings.maxSwapCostBps / 100}% limit, so nothing was sent`,
    );
  }
  const minimumOut = quote - bpsOf(quote, settings.slippageBps);
  if (minimumOut <= 0n) {
    throw new NothingToDo("The accrued rewards are too small to sell");
  }

  const fee = serviceFeeOn(minimumOut, settings);
  const added = minimumOut - fee;
  const stakedAfter = snapshot.staked + added;
  return {
    action: "compound",
    snapshot,
    instructions: [
      ...collectAndOpen,
      sellFor(minimumOut),
      closeAccountInstruction(wsolAccount, wallet, wallet),
      depositInstruction(wallet, stakedAfter, 0),
      ...serviceFeeInstructions(wallet, fee, settings),
    ],
    stakedAfter,
    minRebaseAfter: snapshot.rebaseBalance,
    minLamportsAfter: snapshot.walletLamports - rent - NETWORK_FEE_ALLOWANCE,
    serviceFeeLamports: fee,
    summary: [
      ["Rewards sold", `${formatRebase(sell)} reBase`],
      ["Pool quote", `${formatSol(quote)} SOL (${costBps / 100}% below spot, pool fee included)`],
      ["Minimum accepted", `${formatSol(minimumOut)} SOL (${settings.slippageBps / 100}% slippage limit)`],
      ["reBase deposit fee", "0 SOL"],
      serviceFeeLine(fee, settings),
      ["Added to stake", `${formatSol(added)} SOL`],
      ["Staked after", `${formatSol(stakedAfter)} SOL`],
    ],
  };
}

/**
 * Execute the plan in simulation and confirm the wallet ends up exactly
 * where the plan says: the stake balance to the lamport, and no less reBase
 * or SOL than promised. A plan that fails any of these is never signed.
 */
export async function checkPlan(connection: Connection, plan: Plan): Promise<CheckedPlan> {
  const { snapshot } = plan;
  const result = await simulate(connection, snapshot.wallet, plan.instructions, {
    inspect: [snapshot.stakeAccount, snapshot.rebaseAccount, snapshot.wallet],
    minContextSlot: snapshot.slot,
  });
  const [stake, rebase, wallet] = result.accounts;

  const stakedAfter = stake ? decodeStake(stake.data).balance : 0n;
  if (stakedAfter !== plan.stakedAfter) {
    throw new Error(
      `Simulated stake is ${formatSol(stakedAfter)} SOL, expected ${formatSol(plan.stakedAfter)} SOL. Nothing was sent`,
    );
  }
  const rebaseAfter = rebase ? decodeTokenAccount(rebase.data).amount : 0n;
  if (rebaseAfter < plan.minRebaseAfter) {
    throw new Error(
      `Simulated reBase balance is ${formatRebase(rebaseAfter)}, expected at least ${formatRebase(plan.minRebaseAfter)}. Nothing was sent`,
    );
  }
  const lamportsAfter = wallet?.lamports ?? 0n;
  if (lamportsAfter < plan.minLamportsAfter) {
    throw new Error(
      `Simulated wallet balance is ${formatSol(lamportsAfter)} SOL, expected at least ${formatSol(plan.minLamportsAfter)} SOL. Nothing was sent`,
    );
  }
  return { ...plan, unitsConsumed: result.unitsConsumed };
}

export async function sendPlan(
  connection: Connection,
  signer: Signer,
  plan: CheckedPlan,
  settings: Settings,
  onSignature?: (signature: string) => void,
): Promise<string> {
  if (!signer.publicKey.equals(plan.snapshot.wallet)) {
    throw new Error("The signing key does not match the wallet the plan was built for");
  }
  return signAndSend(connection, signer, plan.instructions, {
    unitsConsumed: plan.unitsConsumed,
    priorityMicroLamports: settings.priorityMicroLamports,
    minContextSlot: plan.snapshot.slot,
    ...(onSignature ? { onSignature } : {}),
  });
}

/** Read live state and build the plan for `action`. */
export async function preparePlan(
  connection: Connection,
  wallet: PublicKey,
  action: Action,
  settings: Settings,
  depositAmount?: bigint | "max",
): Promise<Plan> {
  const snapshot = await fetchSnapshot(connection, wallet);
  switch (action) {
    case "deposit":
      if (depositAmount === undefined) {
        throw new Error("A deposit needs an amount");
      }
      return planDeposit(snapshot, depositAmount, settings);
    case "withdraw":
      return planWithdraw(snapshot);
    case "harvest":
      return planHarvest(snapshot);
    case "compound":
      return planCompound(connection, snapshot, settings);
  }
}
