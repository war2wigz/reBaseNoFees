import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { base58Decode, readI64, readU128, readU64, u16Bytes, u64Bytes } from "../src/bytes.js";
import {
  DAMM_EVENT_AUTHORITY,
  DAMM_POOL_AUTHORITY,
  DAMM_PROGRAM_ID,
  FARM,
  FEE_WALLET,
  ISSUER,
  REBASE_MINT,
  ROUTER_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from "../src/constants.js";
import { decodePool, sellRebaseInstruction, spotLamportsPerRebase } from "../src/damm.js";
import { decodeFarm, decodeStake, depositInstruction, stakeAddress, withdrawInstruction } from "../src/farm.js";
import {
  associatedTokenAddress,
  closeAccountInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  decodeTokenAccount,
  initializeAccount3Instruction,
} from "../src/token.js";

// Fixtures are taken from mainnet transaction
// dbZ6KDSu5FxBbPeKPDqHxBYrMjd2mX1CRYwkQ2GPdHhEh9hM8BoB55HzyjFWMZPjmmCip4BpFcbH2KvpPVLW8ph,
// which withdrew, sold rewards in the pool and re-staked at 0 bps.
const WALLET = new PublicKey("2ziSEpfychFYof9DFYBMg4iCcDegAFaKj6TzzATUkGPm");
const STAKE = "3XzvfQjfS1TmCVcTTpAgdKZwM5uZ9fMY8xGEEgowQzBY";
const REBASE_ACCOUNT = "GhwD7FrqG2tjQ73c62ZuaTobp5BumXQhsZNwtw9gyKR1";
const WSOL_ACCOUNT = new PublicKey("A7vUV9iitcuh2XtrCnVQfvGsoLGqJfr5xanqyWQargnP");

const keys = (instruction: { keys: { pubkey: PublicKey }[] }) =>
  instruction.keys.map((meta) => meta.pubkey.toBase58());
const flags = (instruction: { keys: { isSigner: boolean; isWritable: boolean }[] }) =>
  instruction.keys.map((meta) => `${meta.isWritable ? "w" : "-"}${meta.isSigner ? "s" : "-"}`).join(" ");

test("derived addresses match the published reBase release", () => {
  assert.equal(FARM.toBase58(), "AaDNYuBBrDnRHTnDhAWPodyp6dhyhehYeHNzAAQit9GR");
  assert.equal(ISSUER.toBase58(), "C4jVR8mWY2Fqvz59V9Qik4kDw8ziZwibW6ruqiN7T9d6");
  assert.equal(DAMM_POOL_AUTHORITY.toBase58(), "HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC");
  assert.equal(DAMM_EVENT_AUTHORITY.toBase58(), "3rmHSu74h1ZcmAisVcWerTCiRDQbUrBKmcwptYGjHfet");
  assert.equal(stakeAddress(WALLET).toBase58(), STAKE);
  assert.equal(associatedTokenAddress(WALLET, REBASE_MINT).toBase58(), REBASE_ACCOUNT);
});

test("withdraw matches the instruction accepted on mainnet", () => {
  const instruction = withdrawInstruction(WALLET, new PublicKey(REBASE_ACCOUNT));
  assert.equal(instruction.programId.toBase58(), ROUTER_PROGRAM_ID.toBase58());
  assert.equal(instruction.data.toString("hex"), "0b");
  assert.deepEqual(keys(instruction), [
    WALLET.toBase58(),
    FARM.toBase58(),
    STAKE,
    REBASE_MINT.toBase58(),
    REBASE_ACCOUNT,
    ISSUER.toBase58(),
    TOKEN_PROGRAM_ID.toBase58(),
  ]);
  assert.equal(flags(instruction), "ws w- w- w- w- -- --");
});

test("deposit matches the instruction accepted on mainnet", () => {
  const instruction = depositInstruction(WALLET, 63_228_904_806n);
  assert.equal(instruction.data.toString("hex"), "0a6685bcb80e0000000000");
  assert.deepEqual(keys(instruction), [
    WALLET.toBase58(),
    FARM.toBase58(),
    STAKE,
    FEE_WALLET.toBase58(),
    SystemProgram.programId.toBase58(),
  ]);
  assert.equal(flags(instruction), "ws w- w- w- --");
});

test("deposit defaults to a 0 bps fee and encodes an explicit one", () => {
  assert.deepEqual([...depositInstruction(WALLET, 1n).data.subarray(9)], [0, 0]);
  assert.deepEqual([...depositInstruction(WALLET, 1n, 500).data.subarray(9)], [0xf4, 0x01]);
});

test("deposit rejects amounts and fees the program would reject", () => {
  assert.throws(() => depositInstruction(WALLET, 0n), RangeError);
  assert.throws(() => depositInstruction(WALLET, -1n), RangeError);
  assert.throws(() => depositInstruction(WALLET, 1n << 64n), RangeError);
  assert.throws(() => depositInstruction(WALLET, 1n, 501), RangeError);
  assert.throws(() => depositInstruction(WALLET, 1n, 0.5), RangeError);
});

test("pool sale matches the swap accepted on mainnet", () => {
  const instruction = sellRebaseInstruction({
    wallet: WALLET,
    rebaseAccount: new PublicKey(REBASE_ACCOUNT),
    wsolAccount: WSOL_ACCOUNT,
    amountIn: 10_591_277n,
    minimumOut: 298_876_731n,
  });
  assert.equal(instruction.programId.toBase58(), DAMM_PROGRAM_ID.toBase58());
  assert.equal(instruction.data.toString("hex"), "f8c69e91e17587c82d9ca100000000003b7fd01100000000");
  assert.deepEqual(keys(instruction), [
    "HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC",
    "4QSLGZqeMd6jPRFnEE6nwcorfkiD7sRPkU1T91BrtbKF",
    REBASE_ACCOUNT,
    WSOL_ACCOUNT.toBase58(),
    "BHEMR73HcjH3EF4y2nUfiaGwNJD3unMbRY8RyhZeapAd",
    "9PYsM6aDPkWT7JtRGqv7DHrjsgmiYdBsfxmhZmf6egye",
    REBASE_MINT.toBase58(),
    WSOL_MINT.toBase58(),
    WALLET.toBase58(),
    TOKEN_PROGRAM_ID.toBase58(),
    TOKEN_PROGRAM_ID.toBase58(),
    DAMM_PROGRAM_ID.toBase58(),
    "3rmHSu74h1ZcmAisVcWerTCiRDQbUrBKmcwptYGjHfet",
    DAMM_PROGRAM_ID.toBase58(),
  ]);
  assert.equal(flags(instruction), "-- w- w- w- w- w- -- -- -s -- -- -- -- --");
  assert.throws(
    () => sellRebaseInstruction({ wallet: WALLET, rebaseAccount: WALLET, wsolAccount: WALLET, amountIn: 0n, minimumOut: 0n }),
    RangeError,
  );
});

test("token instructions use the classic SPL layouts", () => {
  const create = createAssociatedTokenAccountIdempotentInstruction(WALLET, WALLET, REBASE_MINT);
  assert.equal(create.data.toString("hex"), "01");
  assert.equal(keys(create)[1], REBASE_ACCOUNT);
  assert.equal(flags(create), "ws w- -- -- -- --");

  const init = initializeAccount3Instruction(WSOL_ACCOUNT, WSOL_MINT, WALLET);
  assert.equal(init.data.toString("hex"), `12${WALLET.toBuffer().toString("hex")}`);
  assert.equal(flags(init), "w- --");

  const close = closeAccountInstruction(WSOL_ACCOUNT, WALLET, WALLET);
  assert.equal(close.data.toString("hex"), "09");
  assert.equal(flags(close), "w- w- -s");
});

test("farm and stake accounts decode at the documented offsets", () => {
  const farm = decodeFarm(
    Buffer.from(
      "Aj931r+FCAAAq/UyawAAAABjd4er7euCAwAAAAAAAAAAIvZdYAcAAAAA4QAAAAAAAP4ZV9cUAAAARXmsexcAAACNPe/eBgAAAA==",
      "base64",
    ),
  );
  assert.deepEqual(farm, {
    total: 9_370_542_176_063n,
    last: 1_798_501_803n,
    index: 253_023_935_103_727_459n,
    issued: 31_681_541_666n,
    remainder: 57_600n,
    supply: 89_512_155_646n,
    peak: 100_859_148_613n,
    claimed: 29_510_024_589n,
  });

  const stake = new Uint8Array(49);
  stake.set([2, ...u64Bytes(5n)], 0);
  stake.set([7], 9);
  stake.set([9], 25);
  assert.deepEqual(decodeStake(stake), { balance: 5n, checkpoint: 7n, unpaid: 9n });

  assert.throws(() => decodeFarm(new Uint8Array(73)), /layout/);
  assert.throws(() => decodeStake(new Uint8Array(48)), /layout/);
});

test("token accounts decode and reject uninitialized data", () => {
  const data = new Uint8Array(165);
  data.set(REBASE_MINT.toBytes(), 0);
  data.set(WALLET.toBytes(), 32);
  data.set(u64Bytes(38_879n), 64);
  assert.throws(() => decodeTokenAccount(data), /initialized/);
  data[108] = 1;
  const account = decodeTokenAccount(data);
  assert.equal(account.amount, 38_879n);
  assert.ok(account.mint.equals(REBASE_MINT) && account.owner.equals(WALLET));
});

test("pool spot price converts the Q64.64 square root", () => {
  const data = new Uint8Array(1112);
  data.set(REBASE_MINT.toBytes(), 168);
  data.set(WSOL_MINT.toBytes(), 200);
  // sqrt price observed on mainnet: about 0.02875 SOL per reBase.
  let sqrt = 98_917_956_842_282_731_938n;
  for (let i = 0; i < 16; i++) {
    data[456 + i] = Number(sqrt & 0xffn);
    sqrt >>= 8n;
  }
  const pool = decodePool(data);
  assert.ok(pool.tokenAMint.equals(REBASE_MINT) && pool.tokenBMint.equals(WSOL_MINT));
  assert.equal(spotLamportsPerRebase(pool), 28_754_831n);
  assert.throws(() => decodePool(new Uint8Array(1111)), /layout/);
});

test("little-endian helpers round-trip and bound-check", () => {
  assert.deepEqual([...u64Bytes(0x0102030405060708n)], [8, 7, 6, 5, 4, 3, 2, 1]);
  assert.equal(readU64(u64Bytes((1n << 64n) - 1n), 0), (1n << 64n) - 1n);
  assert.equal(readI64(u64Bytes((1n << 64n) - 1n), 0), -1n);
  assert.equal(readU128(Uint8Array.from([...u64Bytes(1n), ...u64Bytes(2n)]), 0), (2n << 64n) + 1n);
  assert.deepEqual([...u16Bytes(500)], [0xf4, 0x01]);
  assert.throws(() => u64Bytes(-1n), RangeError);
  assert.throws(() => u16Bytes(65_536), RangeError);
  assert.throws(() => readU64(new Uint8Array(7), 0), RangeError);
});

test("base58 decodes addresses, keeps leading zeros and rejects bad input", () => {
  assert.deepEqual(base58Decode(WALLET.toBase58()), new Uint8Array(WALLET.toBytes()));
  assert.deepEqual(base58Decode("11111111111111111111111111111111"), new Uint8Array(32));
  assert.deepEqual(base58Decode("1112"), Uint8Array.from([0, 0, 0, 1]));
  assert.throws(() => base58Decode("0OIl"), /base58/);
});
