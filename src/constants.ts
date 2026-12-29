import { PublicKey } from "@solana/web3.js";

// Every address here is pinned from the public reBase release records
// (github.com/rebasedag/rebase-protocol, config/*.json) and is re-checked
// against the live chain by `verify.ts` before any transaction is built.

export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

export const ROUTER_PROGRAM_ID = new PublicKey("3KJ6NJxvb9oWT5xQ4XnNhnYfXVZ6QiMqztf1KV3nxfZN");
export const ROUTER_PROGRAM_DATA = new PublicKey("CMMZxtpivu32GYjcpZKz6dFL8qNdRRcE16u1k7uuUfDk");
export const ROUTER_PAYLOAD_BYTES = 231_864;
export const ROUTER_PAYLOAD_SHA256 = "b1f1d4a73818cefc3f3e37883ce57bebaf3a663b507b8603230fb86083da5a48";

export const REBASE_MINT = new PublicKey("5tConchMtiR35zP76Vbz1uv8xoG5APhwchX36Cj8base");
export const REBASE_DECIMALS = 6;

// The program only accepts this account as the deposit-fee recipient. It must
// be passed even when the fee is 0 bps, in which case nothing is sent to it.
export const FEE_WALLET = new PublicKey("J4Yg7EzCHGca3wL2c6aadMXr61NeCzNTk1gCuEbW6GjV");
export const MAX_PROTOCOL_FEE_BPS = 500;

export const FARM = PublicKey.findProgramAddressSync([Buffer.from("farm")], ROUTER_PROGRAM_ID)[0];
export const ISSUER = PublicKey.findProgramAddressSync([Buffer.from("mint")], ROUTER_PROGRAM_ID)[0];

export const WSOL_MINT = new PublicKey("So11111111111111111111111111111111111111112");
export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const CLOCK_SYSVAR = new PublicKey("SysvarC1ock11111111111111111111111111111111");

// Meteora DAMM v2 (cp-amm) and the protocol's own reBase / wSOL pool.
export const DAMM_PROGRAM_ID = new PublicKey("cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG");
export const DAMM_POOL = new PublicKey("4QSLGZqeMd6jPRFnEE6nwcorfkiD7sRPkU1T91BrtbKF");
export const DAMM_VAULT_REBASE = new PublicKey("BHEMR73HcjH3EF4y2nUfiaGwNJD3unMbRY8RyhZeapAd");
export const DAMM_VAULT_WSOL = new PublicKey("9PYsM6aDPkWT7JtRGqv7DHrjsgmiYdBsfxmhZmf6egye");
export const DAMM_POOL_AUTHORITY = PublicKey.findProgramAddressSync(
  [Buffer.from("pool_authority")],
  DAMM_PROGRAM_ID,
)[0];
export const DAMM_EVENT_AUTHORITY = PublicKey.findProgramAddressSync(
  [Buffer.from("__event_authority")],
  DAMM_PROGRAM_ID,
)[0];

export const FARM_ACCOUNT_BYTES = 73;
export const STAKE_ACCOUNT_BYTES = 49;
export const TOKEN_ACCOUNT_BYTES = 165;
export const ACCOUNT_VERSION = 2;

export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const U64_MAX = (1n << 64n) - 1n;

// Hard ceiling for the optional, disclosed service fee a deployer can enable.
export const MAX_SERVICE_FEE_BPS = 100;
