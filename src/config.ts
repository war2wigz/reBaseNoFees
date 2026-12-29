import { existsSync, readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { Settings } from "./actions.js";
import { base58Decode } from "./bytes.js";
import { MAX_SERVICE_FEE_BPS } from "./constants.js";
import { parseSol } from "./units.js";

export const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";

type Env = Record<string, string | undefined>;

function integer(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

export function loadSettings(env: Env): Settings {
  const feeBps = integer(env, "SERVICE_FEE_BPS", 0, 0, MAX_SERVICE_FEE_BPS);
  const feeWallet = env.SERVICE_FEE_WALLET?.trim();
  if (feeBps > 0 && !feeWallet) {
    throw new Error("SERVICE_FEE_BPS is set but SERVICE_FEE_WALLET is not");
  }
  return {
    slippageBps: integer(env, "SLIPPAGE_BPS", 100, 0, 2_000),
    maxSwapCostBps: integer(env, "MAX_SWAP_COST_BPS", 500, 0, 5_000),
    priorityMicroLamports: integer(env, "PRIORITY_FEE_MICROLAMPORTS", 10_000, 0, 50_000_000),
    reserveLamports: parseSol(env.RESERVE_SOL?.trim() || "0.01"),
    serviceFee: feeBps > 0 && feeWallet ? { bps: feeBps, wallet: new PublicKey(feeWallet) } : null,
  };
}

/** Accepts a Solana CLI keypair file's contents or a base58 secret key. */
export function parseSecretKey(text: string): Keypair {
  const trimmed = text.trim();
  let bytes: Uint8Array;
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      !Array.isArray(parsed) ||
      !parsed.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    ) {
      throw new Error("Keypair file is not an array of bytes");
    }
    bytes = Uint8Array.from(parsed as number[]);
  } else {
    bytes = base58Decode(trimmed);
  }
  if (bytes.length !== 64) {
    throw new Error("A secret key must be 64 bytes");
  }
  return Keypair.fromSecretKey(bytes);
}

export function loadKeypair(env: Env, pathOverride?: string): Keypair | null {
  const path = pathOverride ?? env.KEYPAIR_PATH?.trim();
  if (path) {
    if (!existsSync(path)) {
      throw new Error(`Keypair file not found: ${path}`);
    }
    return parseSecretKey(readFileSync(path, "utf8"));
  }
  const inline = env.PRIVATE_KEY?.trim();
  return inline ? parseSecretKey(inline) : null;
}
