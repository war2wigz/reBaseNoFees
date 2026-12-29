import { U64_MAX } from "./constants.js";
import type { FarmState, StakeState } from "./farm.js";

// Port of `Stream::advance` and `Position::settle` from the reBase farm
// (programs/farm/src/stream.rs). It is used to preview rewards only. The
// program recomputes everything on-chain, so a mistake here cannot change
// what the program pays. It can only make a preview or a swap size wrong,
// and the swap size is checked again by simulation before anything is sent.

const SCALE = 1_000_000_000_000_000_000n;
const START = 100_000_000_000n;
const DAY = 86_400n;
const REWARD = 5_200_000_000n;

const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);
const max = (a: bigint, b: bigint): bigint => (a > b ? a : b);

function tierOf(peak: bigint): bigint {
  const ratio = peak / START;
  if (ratio < 1n) {
    throw new Error("Farm peak is below its starting supply");
  }
  return BigInt(ratio.toString(2).length - 1);
}

/** reBase base units emitted per day across all stakers at the current tier. */
export function dailyEmission(farm: FarmState): bigint {
  return REWARD >> tierOf(farm.peak);
}

/** The farm as the program would store it after accruing up to `now`. */
export function advance(farm: FarmState, now: bigint): FarmState {
  const next = { ...farm };
  if (now <= next.last) {
    return next;
  }
  let elapsed = now - next.last;
  next.last = now;
  if (next.total === 0n) {
    next.remainder = 0n;
    return next;
  }
  const before = next.issued;
  while (elapsed > 0n) {
    const tier = tierOf(next.peak);
    const daily = REWARD >> tier;
    const threshold = min(START << (tier + 1n), U64_MAX);
    const remaining = min(threshold - next.supply, U64_MAX - next.issued);
    if (remaining <= 0n || daily === 0n) {
      next.remainder = 0n;
      break;
    }
    const numerator = elapsed * daily + next.remainder;
    let delta: bigint;
    if (numerator >= remaining * DAY) {
      const needed = remaining * DAY - next.remainder;
      elapsed -= (needed + daily - 1n) / daily;
      next.remainder = 0n;
      delta = remaining;
    } else {
      elapsed = 0n;
      next.remainder = numerator % DAY;
      delta = numerator / DAY;
    }
    next.issued += delta;
    next.supply += delta;
    next.peak = max(next.peak, next.supply);
  }
  next.index += ((next.issued - before) * SCALE) / next.total;
  return next;
}

/**
 * Whole reBase base units a full withdrawal would mint if it executed at
 * unix time `now` against this exact farm and stake state.
 */
export function pendingRewards(farm: FarmState, stake: StakeState, now: bigint): bigint {
  if (stake.checkpoint > farm.index) {
    throw new Error("Stake checkpoint is ahead of the farm index");
  }
  const index = advance(farm, max(now, farm.last)).index;
  return (stake.unpaid + (index - stake.checkpoint) * stake.balance) / SCALE;
}

/** Estimated reBase base units this stake earns per day at the current rate. */
export function dailyRewards(farm: FarmState, stake: StakeState): bigint {
  if (farm.total === 0n) {
    return 0n;
  }
  return (dailyEmission(farm) * stake.balance) / farm.total;
}
