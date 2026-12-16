import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { deflate } from "pako";
import {
  bytes, Cursor, encode, ensure, i32, join, lookup, memory, safeNumber, u32, u64, withFile,
  type Source,
} from "./binary";

export const MOUNT = "../../../TS2Prototype/Plugins/DLC/";
const MAGIC = 0x5a6f12e1;
const BLOCK_SIZE = 65536;
const FOOTER_SIZE = 221;
export const REGISTRY = u32(0x717f9ee7, 0xe9b0493a, 0x88b39132, 0x1b388107,
  7, 48, 0, 0, 4, 0, 0, 0, 0);

const sha1 = (data: Buffer) => createHash("sha1").update(data).digest();
const entryBits = (count: number, width: number) =>
  (0xe0800000 | (count << 6) | (width >>> 11)) >>> 0;

export function pathHash(path: string, seed: number) {
  let hash = 14695981039346656037n + BigInt(seed);
  for (const c of Buffer.from(path.toLowerCase(), "utf16le")) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(c)) * 1099511628211n);
  }
  return hash;
}

function descriptor(at: number, data: Buffer) {
  return join(i32(1), u64(at, data.length), sha1(data));
}

function readDescriptor(c: Cursor) {
  return { at: c.offset(), size: c.offset(), digest: c.take(20) };
}

export function withPak<T>(path: string, read: (pak: Pak) => T) {
  return withFile(path, file => read(new Pak(file)));
}

export class Pak {
  readonly files = new Map<string, number>();
  readonly mount: string;
  readonly version: number;
  readonly seed: bigint;
  readonly count: number;
  private readonly source: Source;
  private readonly hashIndex?: ReturnType<typeof readDescriptor>;
  private readonly entries: Buffer;

  constructor(input: Source | Buffer) {
    this.source = Buffer.isBuffer(input) ? memory(input) : input;
    const footer = new Cursor(this.source, this.source.length - FOOTER_SIZE + 16);
    const encrypted = footer.byte();
    const magic = footer.uint();
    this.version = footer.uint();
    ensure(!encrypted && magic === MAGIC && [10, 11].includes(this.version),
      "Expected an unencrypted v10/v11 pak index");
    const index = this.checked(readDescriptor(footer));
    this.mount = index.string();
    this.count = index.int();
    this.seed = index.long();
    if (index.int()) this.hashIndex = readDescriptor(index);
    ensure(index.int(), "Pak needs a full directory index");
    const dirs = this.checked(readDescriptor(index));
    this.entries = index.take(index.int());
    const folders = dirs.int();
    for (let i = 0; i < folders; i++) {
      const dir = dirs.string();
      const count = dirs.int();
      for (let j = 0; j < count; j++) {
        const key = (dir + dirs.string()).replace(/^\/+/, "");
        const offset = dirs.int();
        if (offset >= 0) {
          ensure(!this.files.has(key), `Duplicate pak entry: ${key}`);
          this.files.set(key, offset);
        }
      }
    }
  }

  private checked({ at, size, digest }: ReturnType<typeof readDescriptor>) {
    const data = this.source.readAt(at, size);
    ensure(sha1(data).equals(digest), `Pak index checksum mismatch at ${at}`);
    return new Cursor(memory(data));
  }

  get(key: string, strict = false) {
    const entry = lookup(this.files, key);
    const bits = this.entries.readUInt32LE(entry);
    const offset = bits >>> 31 ? this.entries.readUInt32LE(entry + 4)
      : safeNumber(this.entries.readBigUInt64LE(entry + 4));
    const c = new Cursor(this.source, offset);
    const start = c.long(), size = c.offset(), rawSize = c.offset();
    const method = c.uint(), digest = c.take(20);
    ensure(method <= 1, `Unsupported compression method ${method} in ${key}`);
    const count = method ? c.int() : 0;
    const blocks: [number, number][] = [];
    for (let i = 0; i < count; i++) blocks.push([c.offset(), c.offset()]);
    const flags = c.byte(), width = c.uint();
    ensure(!(flags & 1), `Encrypted entry ${key}`);
    if (strict) {
      ensure(start === 0n && flags === 0 && method === 1 && offset % 2048 === 0,
        `Unexpected output header for ${key}`);
      ensure(count === Math.ceil(rawSize / BLOCK_SIZE) && count > 0 && count < 64 &&
        width === Math.min(BLOCK_SIZE, rawSize) && bits === entryBits(count, width),
        `Bad bitfield in ${key}`);
      ensure(this.entries.readUInt32LE(entry + 8) === rawSize &&
        this.entries.readUInt32LE(entry + 12) === size, `Bad sizes in ${key}`);
      let pos = c.pos - offset;
      for (const [i, [left, right]] of blocks.entries()) {
        const len = count === 1 ? size : this.entries.readUInt32LE(entry + 16 + i * 4);
        ensure(left === pos && right === pos + len, `Bad block in ${key}`);
        pos = right;
      }
      ensure(pos === c.pos - offset + size && sha1(this.source.readAt(c.pos, size)).equals(digest),
        `Bad payload checksum for ${key}`);
    }
    const data = method === 0 ? c.take(size) : Buffer.concat(blocks.map(([left, right]) =>
      inflateSync(this.source.readAt(offset + left, right - left))));
    ensure(data.length === rawSize, `Unexpected decoded length for ${key}`);
    return data;
  }

  verify(expected: ReadonlyMap<string, Buffer>, seed: number) {
    ensure(this.mount === MOUNT && this.version === 11 && this.seed === BigInt(seed),
      "Wrong mount, format, or seed");
    ensure(this.count === expected.size && this.files.size === expected.size,
      "Unexpected, duplicate, or missing pak entries");
    ensure(this.hashIndex, "Missing path hash index");
    const hashes = this.checked(this.hashIndex);
    ensure(hashes.int() === this.count, "Wrong path hash count");
    const offsets = new Map<bigint, number>();
    for (let i = 0; i < this.count; i++) offsets.set(hashes.long(), hashes.int());
    for (const [key, data] of expected) {
      ensure(offsets.get(pathHash(key, seed)) === lookup(this.files, key), `Wrong index for ${key}`);
      ensure(this.get(key, true).equals(data), `Round trip failed for ${key}`);
    }
  }
}

// Insertion order, compression and alignment are part of the release fingerprint.
export function buildPak(files: ReadonlyMap<string, Buffer>, seed: number) {
  const directories = new Map<string, Map<string, number>>([["/", new Map()]]);
  const hashes: Buffer[] = [i32(files.size)];
  const body: Buffer[] = [], entries: Buffer[] = [];
  let bodySize = 0, entryOffset = 0;
  for (const [key, data] of files) {
    const parts = key.split("/");
    ensure(!key.includes("\\") && parts.every(p => p && p !== "." && p !== ".."), `Bad path: ${key}`);
    let dir = "";
    for (const part of parts.slice(0, -1)) {
      dir += part + "/";
      if (!directories.has(dir)) directories.set(dir, new Map());
    }
    lookup(directories, dir || "/").set(parts.at(-1)!, entryOffset);
    hashes.push(u64(pathHash(key, seed)), i32(entryOffset));

    const chunks: Uint8Array[] = [];
    for (let i = 0; i < data.length; i += BLOCK_SIZE) {
      chunks.push(deflate(data.subarray(i, i + BLOCK_SIZE), { level: 6 }));
    }
    const compressed = Buffer.concat(chunks);
    const count = chunks.length, width = Math.min(BLOCK_SIZE, data.length);
    ensure(count > 0 && count < 64 && compressed.length < data.length,
      `Unsupported size or incompressible payload: ${key}`);
    let start = 57 + 16 * count;
    const offsets = chunks.map(chunk => {
      const left = start;
      start += chunk.length;
      return u64(left, start);
    });
    const padding = (2048 - bodySize % 2048) % 2048;
    bodySize += padding;
    const entry = u32(entryBits(count, width), bodySize, data.length, compressed.length,
      ...(count > 1 ? chunks.map(chunk => chunk.length) : []));
    entries.push(entry);
    entryOffset += entry.length;
    body.push(Buffer.alloc(padding), u64(0, compressed.length, data.length), i32(1),
      sha1(compressed), i32(count), ...offsets, bytes(0), u32(width), compressed);
    bodySize += start;
  }

  const dirs = [i32(directories.size)];
  hashes.push(i32(directories.size));
  for (const [folder, contents] of directories) {
    dirs.push(encode(folder), i32(contents.size));
    for (const [name, offset] of contents) dirs.push(encode(name), i32(offset));
    hashes.push(encode(folder), i32(0));
  }
  const hashIndex = Buffer.concat(hashes), directoryIndex = Buffer.concat(dirs);
  const primary = (start: number) => join(encode(MOUNT), i32(files.size), u64(seed),
    descriptor(start, hashIndex), descriptor(start + hashIndex.length, directoryIndex),
    i32(entryOffset), ...entries, i32(0));
  const index = primary(bodySize + primary(0).length);
  const footer = join(Buffer.alloc(17), u32(MAGIC, 11), u64(bodySize, index.length),
    sha1(index), Buffer.from("Zlib"), Buffer.alloc(156));
  const result = join(...body, index, hashIndex, directoryIndex, footer);
  new Pak(result).verify(files, seed);
  return result;
}
