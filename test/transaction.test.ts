import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ComputeBudgetInstruction,
  ComputeBudgetProgram,
  Keypair,
  SystemProgram,
  VersionedTransaction,
  type Connection,
} from "@solana/web3.js";
import { signAndSend } from "../src/transaction.js";

const signer = Keypair.generate();
const instructions = [
  SystemProgram.transfer({ fromPubkey: signer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1n }),
];
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";

type Status = { confirmationStatus?: string; err: unknown } | null;

/** Scripted RPC node. `statuses` are returned one poll at a time, the last one repeating. */
function fakeNode(script: { statuses: Status[]; blockHeights?: number[] }) {
  const sent: Buffer[] = [];
  const sendOptions: unknown[] = [];
  const next = <T>(queue: T[]): T => (queue.length > 1 ? queue.shift()! : queue[0]!);
  const heights = script.blockHeights ?? [100];
  const connection = {
    getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 250 }),
    sendRawTransaction: async (raw: Buffer, options: unknown) => {
      sent.push(Buffer.from(raw));
      sendOptions.push(options);
      return "signature";
    },
    getSignatureStatuses: async () => ({ context: { slot: 1 }, value: [next(script.statuses)] }),
    getBlockHeight: async () => next(heights),
  } as unknown as Connection;
  return { connection, sent, sendOptions };
}

const options = { unitsConsumed: 50_000, priorityMicroLamports: 7_000, minContextSlot: 42, pollIntervalMs: 1 };

test("a confirmed transaction returns its signature and was signed by the wallet", async () => {
  const node = fakeNode({ statuses: [null, { confirmationStatus: "processed", err: null }, { confirmationStatus: "confirmed", err: null }] });
  const seen: string[] = [];
  const signature = await signAndSend(node.connection, signer, instructions, { ...options, onSignature: (s) => seen.push(s) });
  assert.equal(signature, "signature");
  assert.deepEqual(seen, ["signature"]);

  const transaction = VersionedTransaction.deserialize(node.sent[0]!);
  assert.equal(transaction.message.recentBlockhash, BLOCKHASH);
  assert.ok(transaction.message.staticAccountKeys[0]!.equals(signer.publicKey));
  assert.ok(transaction.signatures[0]!.some((byte) => byte !== 0));
  assert.deepEqual(node.sendOptions[0], {
    skipPreflight: false,
    preflightCommitment: "confirmed",
    maxRetries: 0,
    minContextSlot: 42,
  });
});

test("the compute budget is sized from the simulation and capped", async () => {
  const limitOf = async (unitsConsumed: number) => {
    const node = fakeNode({ statuses: [{ confirmationStatus: "finalized", err: null }] });
    await signAndSend(node.connection, signer, instructions, { ...options, unitsConsumed });
    const message = VersionedTransaction.deserialize(node.sent[0]!).message;
    const [limit, price] = message.compiledInstructions.map((compiled) => ({
      programId: message.staticAccountKeys[compiled.programIdIndex]!,
      keys: [],
      data: Buffer.from(compiled.data),
    }));
    assert.ok(limit!.programId.equals(ComputeBudgetProgram.programId));
    assert.equal(ComputeBudgetInstruction.decodeSetComputeUnitPrice(price!).microLamports, 7_000n);
    return ComputeBudgetInstruction.decodeSetComputeUnitLimit(limit!).units;
  };
  assert.equal(await limitOf(50_000), 65_000);
  assert.equal(await limitOf(5_000_000), 1_400_000);
});

test("retries re-broadcast the identical signed bytes", async () => {
  const node = fakeNode({ statuses: [null, null, null, { confirmationStatus: "confirmed", err: null }] });
  await signAndSend(node.connection, signer, instructions, options);
  assert.equal(node.sent.length, 4);
  assert.ok(node.sent.every((raw) => raw.equals(node.sent[0]!)));
});

test("an on-chain failure is reported, not retried", async () => {
  const node = fakeNode({ statuses: [{ confirmationStatus: "confirmed", err: { InstructionError: [2, "Custom"] } }] });
  await assert.rejects(signAndSend(node.connection, signer, instructions, options), /failed on-chain/);
  assert.equal(node.sent.length, 1);
});

test("an expired blockhash stops the wait and says nothing moved", async () => {
  const node = fakeNode({ statuses: [null], blockHeights: [249, 250, 251] });
  await assert.rejects(signAndSend(node.connection, signer, instructions, options), /did not land/);
});

test("a transaction that landed in the last valid block still counts", async () => {
  const node = fakeNode({ statuses: [null, { confirmationStatus: "finalized", err: null }], blockHeights: [251] });
  assert.equal(await signAndSend(node.connection, signer, instructions, options), "signature");
});

test("an absurd priority fee is refused before anything is signed", async () => {
  const node = fakeNode({ statuses: [{ confirmationStatus: "confirmed", err: null }] });
  const costly = { ...options, unitsConsumed: 1_000_000, priorityMicroLamports: 50_000_000 };
  await assert.rejects(signAndSend(node.connection, signer, instructions, costly), /safety limit/);
  assert.equal(node.sent.length, 0);
});
