import { SystemProgram, type Commitment, type Connection, type PublicKey } from "@solana/web3.js";
import { readI64 } from "./bytes.js";
import {
  CLOCK_SYSVAR,
  DAMM_POOL,
  FARM,
  REBASE_MINT,
  ROUTER_PROGRAM_ID,
  STAKE_ACCOUNT_BYTES,
  TOKEN_ACCOUNT_BYTES,
  TOKEN_PROGRAM_ID,
} from "./constants.js";
import { decodePool, spotLamportsPerRebase } from "./damm.js";
import { decodeFarm, decodeStake, stakeAddress, type FarmState, type StakeState } from "./farm.js";
import { dailyRewards, pendingRewards } from "./rewards.js";
import { associatedTokenAddress, decodeTokenAccount } from "./token.js";

export interface Snapshot {
  wallet: PublicKey;
  /** Every field below was read at this one slot. */
  slot: number;
  /** On-chain clock at `slot`, the same clock the farm program reads. */
  unixTime: bigint;
  farm: FarmState;
  stakeAccount: PublicKey;
  /** Null until the wallet's first deposit creates its stake account. */
  stake: StakeState | null;
  staked: bigint;
  /** Whole reBase base units a withdrawal at `unixTime` would mint. */
  pending: bigint;
  dailyRewards: bigint;
  walletLamports: bigint;
  rebaseAccount: PublicKey;
  rebaseAccountExists: boolean;
  rebaseBalance: bigint;
  spotLamportsPerRebase: bigint;
  stakeRent: bigint;
  tokenAccountRent: bigint;
}

export async function fetchSnapshot(
  connection: Connection,
  wallet: PublicKey,
  commitment: Commitment = "confirmed",
): Promise<Snapshot> {
  const stakeAccount = stakeAddress(wallet);
  const rebaseAccount = associatedTokenAddress(wallet, REBASE_MINT);
  const [{ context, value }, stakeRent, tokenAccountRent] = await Promise.all([
    connection.getMultipleAccountsInfoAndContext(
      [FARM, stakeAccount, CLOCK_SYSVAR, wallet, rebaseAccount, DAMM_POOL],
      { commitment },
    ),
    connection.getMinimumBalanceForRentExemption(STAKE_ACCOUNT_BYTES, commitment),
    connection.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_BYTES, commitment),
  ]);
  const [farmInfo, stakeInfo, clockInfo, walletInfo, rebaseInfo, poolInfo] = value;

  if (!farmInfo || !farmInfo.owner.equals(ROUTER_PROGRAM_ID)) {
    throw new Error("The reBase farm account is missing or not owned by the router");
  }
  if (!clockInfo || !poolInfo) {
    throw new Error("The RPC node did not return the clock or the pool account");
  }
  if (walletInfo && (!walletInfo.owner.equals(SystemProgram.programId) || walletInfo.data.length > 0)) {
    throw new Error("The farm only accepts an ordinary system wallet as the staker");
  }

  const farm = decodeFarm(farmInfo.data);
  let stake: StakeState | null = null;
  // Anyone can send lamports to the address before the first deposit. The
  // program still creates the account then, so that is not a stake yet.
  const unopened = stakeInfo?.owner.equals(SystemProgram.programId) && stakeInfo.data.length === 0;
  if (stakeInfo && !unopened) {
    if (!stakeInfo.owner.equals(ROUTER_PROGRAM_ID)) {
      throw new Error("The stake account is not owned by the router");
    }
    stake = decodeStake(stakeInfo.data);
  }

  let rebaseBalance = 0n;
  if (rebaseInfo) {
    const token = decodeTokenAccount(rebaseInfo.data);
    if (
      !rebaseInfo.owner.equals(TOKEN_PROGRAM_ID) ||
      !token.mint.equals(REBASE_MINT) ||
      !token.owner.equals(wallet)
    ) {
      throw new Error("The wallet's reBase token account is not a usable reward destination");
    }
    rebaseBalance = token.amount;
  }

  const unixTime = readI64(clockInfo.data, 32);
  return {
    wallet,
    slot: context.slot,
    unixTime,
    farm,
    stakeAccount,
    stake,
    staked: stake?.balance ?? 0n,
    pending: stake ? pendingRewards(farm, stake, unixTime) : 0n,
    dailyRewards: stake ? dailyRewards(farm, stake) : 0n,
    walletLamports: BigInt(walletInfo?.lamports ?? 0),
    rebaseAccount,
    rebaseAccountExists: Boolean(rebaseInfo),
    rebaseBalance,
    spotLamportsPerRebase: spotLamportsPerRebase(decodePool(poolInfo.data)),
    stakeRent: BigInt(stakeRent),
    tokenAccountRent: BigInt(tokenAccountRent),
  };
}
