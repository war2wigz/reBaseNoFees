import { createHash } from "node:crypto";
import { PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import {
  BPF_LOADER_UPGRADEABLE,
  DAMM_POOL,
  DAMM_PROGRAM_ID,
  DAMM_VAULT_REBASE,
  DAMM_VAULT_WSOL,
  FARM,
  FEE_WALLET,
  ISSUER,
  MAINNET_GENESIS_HASH,
  REBASE_DECIMALS,
  REBASE_MINT,
  ROUTER_PAYLOAD_BYTES,
  ROUTER_PAYLOAD_SHA256,
  ROUTER_PROGRAM_DATA,
  ROUTER_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from "./constants.js";
import { decodePool } from "./damm.js";
import { decodeFarm } from "./farm.js";

const PROGRAM_DATA_HEADER_BYTES = 45;

export class VerificationError extends Error {
  override name = "VerificationError";
}

function require(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new VerificationError(message);
  }
}

/**
 * Refuse to build anything unless the chain still looks exactly like the
 * release this client was written against: Solana mainnet, the pinned router
 * program with no upgrade authority, and the pinned farm, mint, fee wallet
 * and pool. Runs before every command that touches funds.
 */
export async function verifyDeployment(connection: Connection): Promise<void> {
  const [genesis, accounts, programDataHeader] = await Promise.all([
    connection.getGenesisHash(),
    connection.getMultipleAccountsInfo(
      [ROUTER_PROGRAM_ID, FARM, REBASE_MINT, FEE_WALLET, DAMM_POOL],
      { commitment: "finalized" },
    ),
    connection.getAccountInfo(ROUTER_PROGRAM_DATA, {
      commitment: "finalized",
      dataSlice: { offset: 0, length: PROGRAM_DATA_HEADER_BYTES },
    }),
  ]);
  require(genesis === MAINNET_GENESIS_HASH, "This RPC endpoint is not Solana mainnet-beta");

  const [router, farm, mint, feeWallet, pool] = accounts;

  require(
    router && router.executable && router.owner.equals(BPF_LOADER_UPGRADEABLE) && router.data.length === 36,
    "The router is not an upgradeable-loader program",
  );
  require(
    router.data.readUInt32LE(0) === 2 &&
      new PublicKey(router.data.subarray(4, 36)).equals(ROUTER_PROGRAM_DATA),
    "The router's program data account changed",
  );
  require(
    programDataHeader &&
      programDataHeader.owner.equals(BPF_LOADER_UPGRADEABLE) &&
      programDataHeader.data.length === PROGRAM_DATA_HEADER_BYTES &&
      programDataHeader.data.readUInt32LE(0) === 3,
    "The router's program data account is malformed",
  );
  require(
    programDataHeader.data[12] === 0,
    "The router has an upgrade authority again. Its code can no longer be assumed to match the audited release",
  );

  require(farm && farm.owner.equals(ROUTER_PROGRAM_ID), "The farm account is not owned by the router");
  decodeFarm(farm.data);

  require(
    mint &&
      mint.owner.equals(TOKEN_PROGRAM_ID) &&
      mint.data.length === 82 &&
      mint.data.readUInt32LE(0) === 1 &&
      new PublicKey(mint.data.subarray(4, 36)).equals(ISSUER) &&
      mint.data[44] === REBASE_DECIMALS &&
      mint.data.readUInt32LE(46) === 0,
    "The reBase mint is not controlled by the router or has a freeze authority",
  );

  require(
    !feeWallet || (feeWallet.owner.equals(SystemProgram.programId) && feeWallet.data.length === 0),
    "The fixed fee wallet is no longer a plain system account, so deposits would fail",
  );

  require(pool && pool.owner.equals(DAMM_PROGRAM_ID), "The reBase pool is not owned by Meteora DAMM v2");
  const poolState = decodePool(pool.data);
  require(
    poolState.tokenAMint.equals(REBASE_MINT) &&
      poolState.tokenBMint.equals(WSOL_MINT) &&
      poolState.tokenAVault.equals(DAMM_VAULT_REBASE) &&
      poolState.tokenBVault.equals(DAMM_VAULT_WSOL),
    "The reBase pool's mints or vaults do not match the pinned release",
  );
}

/**
 * Download the router's full executable and compare it with the hash in the
 * public release record. Slow (about 230 KB), so it is a separate command.
 */
export async function verifyRouterBytecode(connection: Connection): Promise<string> {
  const info = await connection.getAccountInfo(ROUTER_PROGRAM_DATA, { commitment: "finalized" });
  require(info, "The router's program data account is missing");
  const payload = info.data.subarray(PROGRAM_DATA_HEADER_BYTES);
  const digest = createHash("sha256").update(payload).digest("hex");
  require(
    payload.length === ROUTER_PAYLOAD_BYTES && digest === ROUTER_PAYLOAD_SHA256,
    `The router bytecode (sha256 ${digest}) does not match the published release`,
  );
  return digest;
}
