import { REBASE_DECIMALS } from "./constants.js";

// All amounts are exact integers. Floats never touch a balance.

export function parseDecimal(text: string, decimals: number): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) {
    throw new Error(`"${text}" is not a plain decimal amount`);
  }
  const whole = match[1]!;
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) {
    throw new Error(`"${text}" has more than ${decimals} decimal places`);
  }
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
}

export function formatDecimal(value: bigint, decimals: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

export const parseSol = (text: string): bigint => parseDecimal(text, 9);
export const formatSol = (lamports: bigint): string => formatDecimal(lamports, 9);
export const parseRebase = (text: string): bigint => parseDecimal(text, REBASE_DECIMALS);
export const formatRebase = (units: bigint): string => formatDecimal(units, REBASE_DECIMALS);

export function bpsOf(amount: bigint, bps: number): bigint {
  return (amount * BigInt(bps)) / 10_000n;
}
