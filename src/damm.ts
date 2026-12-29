import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { readU128, u64Bytes } from "./bytes.js";
import {
  DAMM_EVENT_AUTHORITY,
  DAMM_POOL,
  DAMM_POOL_AUTHORITY,
  DAMM_PROGRAM_ID,
  DAMM_VAULT_REBASE,
  DAMM_VAULT_WSOL,
  REBASE_MINT,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from "./constants.js";

// Anchor discriminator of cp-amm `swap`, as used by the reBase router itself.
const SWAP_DISCRIMINATOR = [248, 198, 158, 145, 225, 117, 135, 200];
const POOL_ACCOUNT_BYTES = 1112;

export interface PoolState {
  tokenAMint: PublicKey;
  tokenBMint: PublicKey;
  tokenAVault: PublicKey;
  tokenBVault: PublicKey;
  /** Q64.64 square root of (token B base units per token A base unit). */
  sqrtPrice: bigint;
}

export function decodePool(data: Uint8Array): PoolState {
  if (data.length !== POOL_ACCOUNT_BYTES) {
    throw new Error("Unexpected DAMM v2 pool layout");
  }
  const key = (offset: number) => new PublicKey(data.subarray(offset, offset + 32));
  return {
    tokenAMint: key(168),
    tokenBMint: key(200),
    tokenAVault: key(232),
    tokenBVault: key(264),
    sqrtPrice: readU128(data, 456),
  };
}

/**
 * Lamports one whole reBase is worth at the pool's spot price, before fees
 * and price impact. For display and thresholds only, never for sizing a trade.
 */
export function spotLamportsPerRebase(pool: PoolState): bigint {
  return (pool.sqrtPrice * pool.sqrtPrice * 1_000_000n) >> 128n;
}

/**
 * Sell an exact amount of reBase for wrapped SOL in the protocol's own pool.
 * The pool program reverts unless at least `minimumOut` lamports arrive.
 */
export function sellRebaseInstruction(params: {
  wallet: PublicKey;
  rebaseAccount: PublicKey;
  wsolAccount: PublicKey;
  amountIn: bigint;
  minimumOut: bigint;
}): TransactionInstruction {
  if (params.amountIn <= 0n) {
    throw new RangeError("Swap amount must be positive");
  }
  return new TransactionInstruction({
    programId: DAMM_PROGRAM_ID,
    keys: [
      { pubkey: DAMM_POOL_AUTHORITY, isSigner: false, isWritable: false },
      { pubkey: DAMM_POOL, isSigner: false, isWritable: true },
      { pubkey: params.rebaseAccount, isSigner: false, isWritable: true },
      { pubkey: params.wsolAccount, isSigner: false, isWritable: true },
      { pubkey: DAMM_VAULT_REBASE, isSigner: false, isWritable: true },
      { pubkey: DAMM_VAULT_WSOL, isSigner: false, isWritable: true },
      { pubkey: REBASE_MINT, isSigner: false, isWritable: false },
      { pubkey: WSOL_MINT, isSigner: false, isWritable: false },
      { pubkey: params.wallet, isSigner: true, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      // Passing the program id means "no referral account" in Anchor.
      { pubkey: DAMM_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: DAMM_EVENT_AUTHORITY, isSigner: false, isWritable: false },
      { pubkey: DAMM_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([
      ...SWAP_DISCRIMINATOR,
      ...u64Bytes(params.amountIn),
      ...u64Bytes(params.minimumOut),
    ]),
  });
}
