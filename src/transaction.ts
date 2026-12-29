import {
  ComputeBudgetProgram,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
  type PublicKey,
  type Signer,
  type TransactionInstruction,
} from "@solana/web3.js";

const MAX_COMPUTE_UNITS = 1_400_000;
const PROBE_COMPUTE_UNITS = 600_000;
const MAX_TRANSACTION_BYTES = 1232;
// A mistyped priority fee must not be able to burn a meaningful amount.
const MAX_PRIORITY_FEE_LAMPORTS = 10_000_000;
const PLACEHOLDER_BLOCKHASH = "11111111111111111111111111111111";

export class SimulationError extends Error {
  override name = "SimulationError";
  constructor(
    message: string,
    readonly logs: string[],
  ) {
    super(message);
  }
}

export interface SimulationResult {
  unitsConsumed: number;
  logs: string[];
  /** Post-simulation data and lamports of the requested accounts, in order. */
  accounts: ({ lamports: bigint; data: Buffer } | null)[];
}

function build(
  payer: PublicKey,
  instructions: TransactionInstruction[],
  blockhash: string,
  computeUnits: number,
  priorityMicroLamports: number,
): VersionedTransaction {
  const budget = [ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits })];
  if (priorityMicroLamports > 0) {
    budget.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityMicroLamports }));
  }
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [...budget, ...instructions],
  }).compileToV0Message();
  const transaction = new VersionedTransaction(message);
  if (transaction.serialize().length > MAX_TRANSACTION_BYTES) {
    throw new Error("Transaction is too large to send");
  }
  return transaction;
}

/**
 * Run the instructions against current chain state without signing or
 * sending, and return the state the listed accounts would end up in.
 */
export async function simulate(
  connection: Connection,
  payer: PublicKey,
  instructions: TransactionInstruction[],
  options: { inspect: PublicKey[]; minContextSlot: number },
): Promise<SimulationResult> {
  const transaction = build(payer, instructions, PLACEHOLDER_BLOCKHASH, PROBE_COMPUTE_UNITS, 0);
  const { value } = await connection.simulateTransaction(transaction, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
    minContextSlot: options.minContextSlot,
    accounts: { encoding: "base64", addresses: options.inspect.map((key) => key.toBase58()) },
  });
  const logs = value.logs ?? [];
  if (value.err) {
    throw new SimulationError(`Simulation failed: ${JSON.stringify(value.err)}`, logs);
  }
  if (
    !value.accounts ||
    value.accounts.length !== options.inspect.length ||
    value.unitsConsumed === undefined
  ) {
    throw new SimulationError("The RPC node returned an incomplete simulation", logs);
  }
  return {
    unitsConsumed: value.unitsConsumed,
    logs,
    accounts: value.accounts.map((account) =>
      account
        ? { lamports: BigInt(account.lamports), data: Buffer.from(account.data[0] ?? "", "base64") }
        : null,
    ),
  };
}

export interface SendOptions {
  unitsConsumed: number;
  priorityMicroLamports: number;
  minContextSlot: number;
  onSignature?: (signature: string) => void;
  pollIntervalMs?: number;
}

/**
 * Sign, broadcast and wait for confirmation. The same signed bytes are
 * re-broadcast until they confirm or their blockhash expires, so a retry can
 * never execute the instructions twice.
 */
export async function signAndSend(
  connection: Connection,
  signer: Signer,
  instructions: TransactionInstruction[],
  options: SendOptions,
): Promise<string> {
  const computeUnits = Math.min(MAX_COMPUTE_UNITS, Math.ceil(options.unitsConsumed * 1.2) + 5_000);
  const priorityFee = Math.ceil((computeUnits * options.priorityMicroLamports) / 1_000_000);
  if (priorityFee > MAX_PRIORITY_FEE_LAMPORTS) {
    throw new Error(
      `The priority fee would be ${priorityFee} lamports, above the ${MAX_PRIORITY_FEE_LAMPORTS} lamport safety limit. Nothing was sent`,
    );
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const transaction = build(
    signer.publicKey,
    instructions,
    blockhash,
    computeUnits,
    options.priorityMicroLamports,
  );
  transaction.sign([signer]);
  const raw = transaction.serialize();

  // The RPC node simulates once more with the real signature before relaying.
  const signature = await connection.sendRawTransaction(raw, {
    skipPreflight: false,
    preflightCommitment: "confirmed",
    maxRetries: 0,
    minContextSlot: options.minContextSlot,
  });
  options.onSignature?.(signature);

  const pollIntervalMs = options.pollIntervalMs ?? 2_000;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    const [statuses, blockHeight] = await Promise.all([
      connection.getSignatureStatuses([signature]),
      connection.getBlockHeight("confirmed"),
    ]);
    const status = statuses.value[0];
    if (status?.err) {
      throw new Error(`Transaction ${signature} failed on-chain: ${JSON.stringify(status.err)}`);
    }
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
      return signature;
    }
    if (status) {
      continue;
    }
    if (blockHeight > lastValidBlockHeight) {
      // It may have landed in the last valid block. Look once more, in full history.
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs * 2));
      const final = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
      const landed = final.value[0];
      if (landed?.err) {
        throw new Error(`Transaction ${signature} failed on-chain: ${JSON.stringify(landed.err)}`);
      }
      if (landed) {
        return signature;
      }
      throw new Error(
        `Transaction ${signature} did not land before its blockhash expired and can no longer execute. ` +
          "Nothing was moved. Check `status` before retrying.",
      );
    }
    await connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => undefined);
  }
}
