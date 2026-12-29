import assert from "node:assert/strict";
import { test } from "node:test";
import type { FarmState, StakeState } from "../src/farm.js";
import { advance, dailyEmission, dailyRewards, pendingRewards } from "../src/rewards.js";

// These mirror the unit tests of the on-chain ledger in
// rebase-protocol/programs/farm/src/stream.rs, with the same expected values.

const SCALE = 10n ** 18n;
const START = 100_000_000_000n;
const REWARD = 5_200_000_000n;
const U64_MAX = (1n << 64n) - 1n;

const farm = (overrides: Partial<FarmState> = {}): FarmState => ({
  total: 0n,
  last: 0n,
  index: 0n,
  issued: 0n,
  remainder: 0n,
  supply: START,
  peak: START,
  claimed: 0n,
  ...overrides,
});

test("no rewards accrue while nothing is staked", () => {
  let state = advance(farm(), 86_400n);
  assert.equal(state.issued, 0n);
  state = advance({ ...state, total: 10n }, 172_800n);
  assert.equal(state.issued, REWARD);
});

test("one delayed settlement equals hourly settlements across tiers", () => {
  let hourly = farm({ total: 1n });
  for (let hour = 1n; hour <= 365n * 24n; hour++) {
    hourly = advance(hourly, 3_600n * hour);
  }
  const once = advance(farm({ total: 1n }), 86_400n * 365n);
  assert.deepEqual(once, hourly);
  assert.equal(once.issued, 649_499_989_583n);
});

test("the rate halves exactly at a supply doubling", () => {
  const state = advance(farm({ total: 1n, issued: START, supply: START * 2n, peak: START * 2n }), 86_400n);
  assert.equal(state.issued, START + REWARD / 2n);
  assert.equal(dailyEmission(farm({ peak: START * 2n })), REWARD / 2n);
  assert.equal(dailyEmission(farm({ peak: START * 2n - 1n })), REWARD);
});

test("the peak does not rewind at the integer limit", () => {
  let state = advance(farm({ total: 1n, supply: U64_MAX - 1n, peak: U64_MAX - 1n }), 86_400n);
  assert.deepEqual([state.supply, state.issued, state.index], [U64_MAX, 1n, SCALE]);
  state = advance(state, 172_800n);
  assert.deepEqual([state.issued, state.remainder], [1n, 0n]);
});

test("the full clock range fits the scaled accounting", () => {
  const state = advance(farm({ total: 1n }), U64_MAX);
  assert.ok(state.peak > START * 1024n);
  const stake: StakeState = { balance: 1n, checkpoint: 0n, unpaid: 0n };
  assert.equal(pendingRewards(farm({ total: 1n }), stake, U64_MAX), state.issued);
  assert.equal(state.supply, START + state.issued);
  assert.equal(state.supply, state.peak);
});

test("batched accrual matches a second-by-second model", () => {
  let seed = 0xdec1_2026n;
  const sample = () => {
    seed ^= (seed << 13n) & U64_MAX;
    seed ^= seed >> 7n;
    seed ^= (seed << 17n) & U64_MAX;
    return seed;
  };
  let state = farm({ total: 1n });
  let [now, issued, fraction] = [0n, 0n, 0n];
  let [current, peak, next, rate] = [START, START, START * 2n, REWARD];
  for (let round = 0; round < 512; round++) {
    const seconds = sample() % 1024n;
    for (let second = 0n; second < seconds; second++) {
      fraction += rate;
      const wanted = fraction / 86_400n;
      const units = wanted < next - current ? wanted : next - current;
      current += units;
      if (current > peak) peak = current;
      issued += units;
      fraction %= 86_400n;
      if (current === next) {
        fraction = 0n;
        next *= 2n;
        rate /= 2n;
      }
    }
    now += seconds;
    state = advance(state, now);
    assert.deepEqual(
      [state.supply, state.peak, state.issued, state.remainder],
      [current, peak, issued, fraction],
    );
    assert.equal(state.index, issued * SCALE);
  }
});

test("pending rewards follow the stake's share and keep the fraction", () => {
  const live = farm({ total: 4n, last: 1_000n });
  const stake: StakeState = { balance: 1n, checkpoint: 0n, unpaid: SCALE / 2n };
  // One day emits 5,200 reBase. A quarter share plus half a unit of prior credit.
  assert.equal(pendingRewards(live, stake, 1_000n + 86_400n), REWARD / 4n);
  assert.equal(pendingRewards(live, { ...stake, unpaid: SCALE }, 1_000n + 86_400n), REWARD / 4n + 1n);
  assert.equal(dailyRewards(live, stake), REWARD / 4n);
  assert.equal(dailyRewards(farm(), stake), 0n);
});

test("pending rewards never decrease as time passes and ignore a clock behind the farm", () => {
  const live = farm({ total: 9_370_542_176_063n, last: 1_798_501_803n, index: 253_023_935_103_727_459n, issued: 31_681_541_666n, remainder: 57_600n, supply: 89_512_155_646n, peak: 100_859_148_613n, claimed: 29_510_024_589n });
  const stake: StakeState = { balance: 63_228_904_806n, checkpoint: 253_000_000_000_000_000n, unpaid: 0n };
  let previous = pendingRewards(live, stake, live.last - 10n);
  assert.equal(previous, pendingRewards(live, stake, live.last));
  for (let seconds = 1n; seconds <= 600n; seconds++) {
    const current = pendingRewards(live, stake, live.last + seconds);
    assert.ok(current >= previous);
    previous = current;
  }
});

test("a stake checkpoint ahead of the farm is rejected", () => {
  assert.throws(() => pendingRewards(farm(), { balance: 1n, checkpoint: 1n, unpaid: 0n }, 0n), /checkpoint/);
});
