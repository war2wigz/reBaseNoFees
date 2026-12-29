import { U64_MAX } from "./constants.js";

export function readU64(data: Uint8Array, offset: number): bigint {
  return readUint(data, offset, 8);
}

export function readU128(data: Uint8Array, offset: number): bigint {
  return readUint(data, offset, 16);
}

export function readI64(data: Uint8Array, offset: number): bigint {
  return BigInt.asIntN(64, readUint(data, offset, 8));
}

function readUint(data: Uint8Array, offset: number, size: number): bigint {
  if (offset < 0 || offset + size > data.length) {
    throw new RangeError(`Cannot read ${size} bytes at offset ${offset} of ${data.length}`);
  }
  let value = 0n;
  for (let i = size - 1; i >= 0; i--) {
    value = (value << 8n) | BigInt(data[offset + i]!);
  }
  return value;
}

export function u64Bytes(value: bigint): Uint8Array {
  if (value < 0n || value > U64_MAX) {
    throw new RangeError(`${value} does not fit in a u64`);
  }
  const out = new Uint8Array(8);
  let rest = value;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

export function u16Bytes(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError(`${value} does not fit in a u16`);
  }
  return Uint8Array.of(value & 0xff, value >> 8);
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Decode(text: string): Uint8Array {
  let value = 0n;
  for (const char of text) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) {
      throw new Error("Invalid base58 character");
    }
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.push(Number(value & 0xffn));
    value >>= 8n;
  }
  for (const char of text) {
    if (char !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}
