import { bytes, Cursor, ensure, i32, join, lookup, memory, safeNumber } from "./binary";

const IMPORT_BYTES = 28, EXPORT_BYTES = 104;
const tableOffset = (data: Buffer) => 41 + 20 * data.readInt32LE(20);

export function nameTable(data: Buffer) {
  const at = tableOffset(data);
  const count = data.readInt32LE(at);
  const cursor = new Cursor(memory(data), data.readInt32LE(at + 4));
  const rows = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const start = cursor.pos;
    const name = cursor.string();
    cursor.take(4); // Preserve both original UE name hashes.
    rows.set(name, data.subarray(start, cursor.pos));
  }
  ensure(rows.size === count, "Duplicate name table entry");
  return rows;
}

export function nameAt(names: readonly string[], index: number, suffix = 0) {
  ensure(names[index] !== undefined, `Unknown name index ${index}`);
  return names[index] + (suffix ? `_${suffix - 1}` : "");
}

export class Asset {
  readonly names: string[];
  readonly imports = new Map<number, string>();
  readonly exports = new Map<number, string>();
  readonly objects: Map<number, string>;
  readonly raw = new Map<number, Buffer>();
  private readonly rows: Map<string, Buffer>;
  private readonly namesAt: number;
  private readonly importsAt: number;
  private readonly exportsAt: number;
  private readonly dependenciesAt: number;
  private readonly order: number[];

  constructor(readonly header: Buffer, readonly body: Buffer) {
    this.rows = nameTable(header);
    this.names = [...this.rows.keys()];
    const at = tableOffset(header);
    this.namesAt = header.readInt32LE(at + 4);
    const count = header.readInt32LE(at + 16);
    this.exportsAt = header.readInt32LE(at + 20);
    const imports = header.readInt32LE(at + 24);
    this.importsAt = header.readInt32LE(at + 28);
    this.dependenciesAt = header.readInt32LE(at + 32);
    const end = [...this.rows.values()].reduce((pos, row) => pos + row.length, this.namesAt);
    ensure(end === this.importsAt, "Unexpected name map layout");
    ensure(this.importsAt + imports * IMPORT_BYTES === this.exportsAt &&
      this.exportsAt + count * EXPORT_BYTES === this.dependenciesAt, "Unexpected import/export layout");
    for (let i = 0; i < imports; i++) {
      this.imports.set(-1 - i, this.name(header, this.importsAt + i * IMPORT_BYTES + 20));
    }
    const offsets = new Map<number, number>();
    for (let i = 1; i <= count; i++) {
      const pos = this.exportOffset(i);
      this.exports.set(i, this.name(header, pos + 16));
      const size = safeNumber(header.readBigInt64LE(pos + 28));
      const start = safeNumber(header.readBigInt64LE(pos + 36)) - header.length;
      ensure(size >= 0 && start >= 0 && start + size <= body.length, `Truncated export ${i}`);
      offsets.set(i, start);
      this.raw.set(i, body.subarray(start, start + size));
    }
    this.order = [...offsets.keys()].sort((a, b) => lookup(offsets, a) - lookup(offsets, b));
    let next = 0;
    for (const i of this.order) {
      ensure(next === offsets.get(i), `Non-contiguous export ${i}`);
      next += this.piece(i).length;
    }
    ensure(next === body.length - 4, "Unexpected end of export data");
    this.objects = new Map([[0, "null"], ...this.imports, ...this.exports]);
  }

  private exportOffset(i: number) {
    return this.exportsAt + (i - 1) * EXPORT_BYTES;
  }

  piece(index: number) { return lookup(this.raw, index); }

  name(buf: Buffer, at: number) {
    return nameAt(this.names, buf.readInt32LE(at), buf.readInt32LE(at + 4));
  }

  call(fn: string, ...args: Buffer[]) {
    const entry = [...this.imports].find(([, name]) => name === fn);
    ensure(entry, `Missing import ${fn}`);
    return join(bytes(0x68), i32(entry[0]), ...args, bytes(0x16));
  }

  private checkSummary() {
    const fields = [[-169, this.header.length], [-152, this.names.length], [-76, this.names.length],
      [-132, this.exportsAt], [-124, this.importsAt], [-120, this.dependenciesAt]];
    for (const [offset, expected] of fields) {
      ensure(this.header.readInt32LE(this.namesAt + offset) === expected, `Unexpected package field ${offset}`);
    }
    ensure(this.header.readBigInt64LE(this.namesAt - 24) === BigInt(this.header.length + this.body.length - 4),
      "Unexpected bulk data offset");
  }

  rebuild(names: string[], extraRows: ReadonlyMap<string, Buffer>, changes: ReadonlyMap<number, Buffer>) {
    this.checkSummary();
    ensure(new Set(names).size === names.length, "Duplicate replacement name");
    const encoded = Buffer.concat(names.map(name => this.rows.get(name) ?? lookup(extraRows, name)));
    const at = this.namesAt;
    const header = join(this.header.subarray(0, at), encoded, this.header.subarray(this.importsAt));
    const delta = header.length - this.header.length;
    for (const field of [-132, -124, -120, -28, -4]) {
      header.writeInt32LE(this.header.readInt32LE(at + field) + delta, at + field);
    }
    for (const field of [-152, -76]) header.writeInt32LE(names.length, at + field);
    header.writeInt32LE(header.length, at - 169);
    let offset = header.length;
    const pieces = this.order.map(i => {
      const piece = changes.get(i) ?? this.piece(i);
      const pos = this.exportOffset(i) + delta + 28;
      header.writeBigInt64LE(BigInt(piece.length), pos);
      header.writeBigInt64LE(BigInt(offset), pos + 8);
      offset += piece.length;
      return piece;
    });
    header.writeBigInt64LE(BigInt(offset), at - 24);
    const rebuilt = new Asset(header, join(...pieces, this.body.subarray(-4)));
    rebuilt.checkSummary();
    ensure(names.every((name, i) => name === rebuilt.names[i]) && this.exports.size === rebuilt.exports.size,
      "Name or export ordering changed unexpectedly");
    ensure(this.header.subarray(this.importsAt, this.exportsAt)
      .equals(header.subarray(rebuilt.importsAt, rebuilt.exportsAt)), "Imports changed");
    ensure(this.header.subarray(this.dependenciesAt).equals(header.subarray(rebuilt.dependenciesAt)),
      "Dependencies changed");
    const changed = new Set(changes.keys());
    for (const [i, name] of this.exports) {
      ensure(rebuilt.exports.get(i) === name, `Export ${i} renamed`);
      const old = this.exportOffset(i), current = rebuilt.exportOffset(i);
      for (const [left, right] of [[0, 28], [44, EXPORT_BYTES]]) {
        ensure(this.header.subarray(old + left, old + right).equals(header.subarray(current + left, current + right)),
          `Export metadata changed for ${i}`);
      }
      if (!this.piece(i).equals(rebuilt.piece(i))) ensure(changed.delete(i), `Unexpected changed export ${i}`);
    }
    ensure(!changed.size, "Unexpected changed exports");
    return rebuilt;
  }
}
