import { closeSync, fstatSync, openSync, readSync } from "node:fs";

export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function lookup<K, V>(map: ReadonlyMap<K, V>, key: K): V {
  const value = map.get(key);
  ensure(value !== undefined, `Missing entry: ${key}`);
  return value;
}

export function safeNumber(value: bigint): number {
  const n = Number(value);
  ensure(Number.isSafeInteger(n), `Out of range: ${value}`);
  return n;
}

export const bytes = (...values: number[]) => Buffer.from(values);
export const join = (...parts: Uint8Array[]) => Buffer.concat(parts);

export function i32(...values: number[]) {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => buf.writeInt32LE(v, i * 4));
  return buf;
}

export function u32(...values: number[]) {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => buf.writeUInt32LE(v, i * 4));
  return buf;
}

export function u64(...values: (number | bigint)[]) {
  const buf = Buffer.alloc(values.length * 8);
  values.forEach((v, i) => buf.writeBigUInt64LE(BigInt(v), i * 8));
  return buf;
}

export function encode(value: string) {
  ensure(/^[\x01-\x7f]*$/.test(value), "Expected an ASCII pak path");
  return join(i32(value.length + 1), Buffer.from(value + "\0", "ascii"));
}

export interface Source {
  readonly length: number;
  readAt(offset: number, size: number): Buffer;
}

function bounds(length: number, offset: number, size: number) {
  ensure(offset >= 0 && size >= 0 && offset + size <= length,
    `Read outside data: ${offset} + ${size} of ${length}`);
}

export function memory(data: Buffer): Source {
  return {
    length: data.length,
    readAt(offset, size) {
      bounds(data.length, offset, size);
      return data.subarray(offset, offset + size);
    },
  };
}

// Synchronous, positional reads keep multi-GB stock archives off the JS heap.
export function withFile<T>(path: string, read: (file: Source) => T): T {
  const fd = openSync(path, "r");
  try {
    const { size: length } = fstatSync(fd);
    return read({
      length,
      readAt(offset, size) {
        bounds(length, offset, size);
        const out = Buffer.alloc(size);
        for (let done = 0; done < size;) {
          const n = readSync(fd, out, done, size - done, offset + done);
          ensure(n > 0, `Unexpected EOF in ${path}`);
          done += n;
        }
        return out;
      },
    });
  } finally {
    closeSync(fd);
  }
}

export class Cursor {
  constructor(readonly source: Source, public pos = 0) {}

  take(size: number) {
    const buf = this.source.readAt(this.pos, size);
    this.pos += size;
    return buf;
  }

  byte() { return this.take(1)[0]; }
  int() { return this.take(4).readInt32LE(); }
  uint() { return this.take(4).readUInt32LE(); }
  long() { return this.take(8).readBigUInt64LE(); }
  offset() { return safeNumber(this.long()); }

  string() {
    const n = this.int();
    ensure(Math.abs(n) <= 65536, "Unexpected UE string length");
    if (!n) return "";
    const width = n < 0 ? 2 : 1;
    const data = this.take(width * Math.abs(n));
    ensure(data.subarray(-width).every(b => b === 0), "Unterminated UE string");
    return data.toString(n < 0 ? "utf16le" : "utf8", 0, data.length - width);
  }
}
