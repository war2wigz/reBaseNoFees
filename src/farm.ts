import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { readU128, readU64, u16Bytes, u64Bytes } from "./bytes.js";
import {
  ACCOUNT_VERSION,
  FARM,
  FARM_ACCOUNT_BYTES,
  FEE_WALLET,
  ISSUER,
  MAX_PROTOCOL_FEE_BPS,
  REBASE_MINT,
  ROUTER_PROGRAM_ID,
  STAKE_ACCOUNT_BYTES,
  TOKEN_PROGRAM_ID,
} from "./constants.js";

const DEPOSIT_TAG = 10;
const WITHDRAW_TAG = 11;

export interface FarmState {
  /** Net lamports staked by everyone. */
  total: bigint;
  /** Unix time of the last accrual. */
  last: bigint;
  /** Cumulative reward per staked lamport, scaled by 1e18. */
  index: bigint;
  issued: bigint;
  remainder: bigint;
  supply: bigint;
  peak: bigint;
  claimed: bigint;
}

export interface StakeState {
  /** Net lamports this wallet has staked. */
  balance: bigint;
  checkpoint: bigint;
  /** Reward credit scaled by 1e18, including the fractional part. */
  unpaid: bigint;
}

export function stakeAddress(wallet: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("stake"), wallet.toBuffer()],
    ROUTER_PROGRAM_ID,
  )[0];
}

export function decodeFarm(data: Uint8Array): FarmState {
  if (data.length !== FARM_ACCOUNT_BYTES || data[0] !== ACCOUNT_VERSION) {
    throw new Error("Unexpected farm account layout");
  }
  return {
    total: readU64(data, 1),
    last: readU64(data, 9),
    index: readU128(data, 17),
    issued: readU64(data, 33),
    remainder: readU64(data, 41),
    supply: readU64(data, 49),
    peak: readU64(data, 57),
    claimed: readU64(data, 65),
  };
}

export function decodeStake(data: Uint8Array): StakeState {
  if (data.length !== STAKE_ACCOUNT_BYTES || data[0] !== ACCOUNT_VERSION) {
    throw new Error("Unexpected stake account layout");
  }
  return {
    balance: readU64(data, 1),
    checkpoint: readU128(data, 9),
    unpaid: readU128(data, 25),
  };
}

/**
 * Deposit or top up. The program moves `gross` lamports out of the wallet:
 * `floor(gross * feeBps / 10000)` to the fixed fee wallet and the rest into
 * the wallet's stake account. The fee is chosen by the depositor, 0 to 500.
 */
export function depositInstruction(
  wallet: PublicKey,
  grossLamports: bigint,
  feeBps = 0,
): TransactionInstruction {
  if (grossLamports <= 0n) {
    throw new RangeError("Deposit must be positive");
  }
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > MAX_PROTOCOL_FEE_BPS) {
    throw new RangeError(`Fee must be 0 to ${MAX_PROTOCOL_FEE_BPS} basis points`);
  }
  return new TransactionInstruction({
    programId: ROUTER_PROGRAM_ID,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: true },
      { pubkey: FARM, isSigner: false, isWritable: true },
      { pubkey: stakeAddress(wallet), isSigner: false, isWritable: true },
      { pubkey: FEE_WALLET, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([DEPOSIT_TAG, ...u64Bytes(grossLamports), ...u16Bytes(feeBps)]),
  });
}

/**
 * Full exit. Returns the whole staked balance to the wallet and mints every
 * whole unit of accrued reBase to `destination`, which must already be an
 * initialized reBase token account owned by the wallet. The program offers no
 * partial withdrawal and no separate claim.
 */
export function withdrawInstruction(wallet: PublicKey, destination: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: ROUTER_PROGRAM_ID,
    keys: [
      { pubkey: wallet, isSigner: true, isWritable: true },
      { pubkey: FARM, isSigner: false, isWritable: true },
      { pubkey: stakeAddress(wallet), isSigner: false, isWritable: true },
      { pubkey: REBASE_MINT, isSigner: false, isWritable: true },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: ISSUER, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([WITHDRAW_TAG]),
  });
}
