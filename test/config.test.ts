import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { loadSettings, parseSecretKey } from "../src/config.js";
import { bpsOf, formatRebase, formatSol, parseRebase, parseSol } from "../src/units.js";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Encode(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let text = "";
  while (value > 0n) {
    text = BASE58[Number(value % 58n)] + text;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    text = `1${text}`;
  }
  return text;
}

test("amounts parse and format exactly", () => {
  assert.equal(parseSol("1"), 1_000_000_000n);
  assert.equal(parseSol("0.000000001"), 1n);
  assert.equal(parseSol(" 63.228904806 "), 63_228_904_806n);
  assert.equal(parseSol("18446744073.709551615"), (1n << 64n) - 1n);
  assert.equal(parseRebase("10.591277"), 10_591_277n);
  assert.equal(formatSol(63_228_904_806n), "63.228904806");
  assert.equal(formatSol(1_000_000_000n), "1");
  assert.equal(formatSol(0n), "0");
  assert.equal(formatSol(-5_000n), "-0.000005");
  assert.equal(formatRebase(38_879n), "0.038879");
});

test("ambiguous or over-precise amounts are rejected", () => {
  for (const bad of ["", "abc", "1e9", "-1", "1,5", ".5", "1.", "0x10", "1.0000000001"]) {
    assert.throws(() => parseSol(bad), /amount|decimal/, bad);
  }
  assert.throws(() => parseRebase("1.0000001"), /decimal places/);
});

test("basis points round down", () => {
  assert.equal(bpsOf(10_000_000_000n, 500), 500_000_000n);
  assert.equal(bpsOf(199n, 100), 1n);
  assert.equal(bpsOf(99n, 100), 0n);
});

test("settings default to no service fee and sane limits", () => {
  assert.deepEqual(loadSettings({}), {
    slippageBps: 100,
    maxSwapCostBps: 500,
    priorityMicroLamports: 10_000,
    reserveLamports: 10_000_000n,
    serviceFee: null,
  });
});

test("settings read overrides and validate them", () => {
  const wallet = Keypair.generate().publicKey.toBase58();
  const settings = loadSettings({
    SLIPPAGE_BPS: "50",
    RESERVE_SOL: "0.02",
    SERVICE_FEE_BPS: "100",
    SERVICE_FEE_WALLET: wallet,
  });
  assert.equal(settings.slippageBps, 50);
  assert.equal(settings.reserveLamports, 20_000_000n);
  assert.equal(settings.serviceFee?.bps, 100);
  assert.equal(settings.serviceFee?.wallet.toBase58(), wallet);

  assert.equal(loadSettings({ SERVICE_FEE_WALLET: wallet }).serviceFee, null);
  assert.throws(() => loadSettings({ SERVICE_FEE_BPS: "101", SERVICE_FEE_WALLET: wallet }), /SERVICE_FEE_BPS/);
  assert.throws(() => loadSettings({ SERVICE_FEE_BPS: "100" }), /SERVICE_FEE_WALLET/);
  assert.throws(() => loadSettings({ SERVICE_FEE_BPS: "100", SERVICE_FEE_WALLET: "nope" }));
  assert.throws(() => loadSettings({ SLIPPAGE_BPS: "1.5" }), /SLIPPAGE_BPS/);
  assert.throws(() => loadSettings({ SLIPPAGE_BPS: "2001" }), /SLIPPAGE_BPS/);
  assert.throws(() => loadSettings({ PRIORITY_FEE_MICROLAMPORTS: "5000001" }), /PRIORITY_FEE/);
});

test("secret keys load from a keypair file or base58 and must be whole", () => {
  const keypair = Keypair.generate();
  const json = JSON.stringify([...keypair.secretKey]);
  assert.ok(parseSecretKey(json).publicKey.equals(keypair.publicKey));
  assert.ok(parseSecretKey(`${base58Encode(keypair.secretKey)}\n`).publicKey.equals(keypair.publicKey));
  assert.throws(() => parseSecretKey(JSON.stringify([...keypair.secretKey.subarray(0, 32)])), /64 bytes/);
  assert.throws(() => parseSecretKey("[1, 2, 256]"), /array of bytes/);
  assert.throws(() => parseSecretKey(base58Encode(keypair.publicKey.toBytes())), /64 bytes/);
});
