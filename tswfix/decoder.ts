import { type Asset, nameAt } from "./asset";
import { ensure, lookup } from "./binary";

export type ScriptAsset = Pick<Asset, "names" | "objects" | "exports" | "raw">;

const constants = new Map<number, string>([
  [0x0b, ""], [0x17, "self"], [0x25, "0"], [0x26, "1"], [0x27, "true"], [0x28, "false"],
  [0x2a, "null"], [0x2d, "noiface"], [0x4d, "pop"], [0x53, "end"],
]);

// Only the Kismet subset used by these assets. Serialized bytes and VM addresses
// advance independently for references, FNames and property paths.
export class Reader {
  pos = 0;
  ip = 0;

  constructor(readonly asset: ScriptAsset, readonly code: Buffer) {}

  private advance(size: number, memory = size) {
    const start = this.pos;
    this.pos += size;
    this.ip += memory;
    return start;
  }

  private byte() { return this.code.readUInt8(this.advance(1)); }
  private short() { return this.code.readUInt16LE(this.advance(2)); }
  private int(mem = 4) { return this.code.readInt32LE(this.advance(4, mem)); }
  private float() { return this.code.readFloatLE(this.advance(4)); }
  private fname(mem = 12) { return nameAt(this.asset.names, this.int(mem), this.int(0)); }
  private ref() { return lookup(this.asset.objects, this.int(8)); }

  private prop() {
    const n = this.int(8);
    ensure(n >= 0 && n <= 10, `Unexpected property path length: ${n}`);
    const parts = Array.from({ length: n }, () => this.fname(0));
    this.int(0);
    return parts.join(".");
  }

  private seq(end = 0x16): string {
    const args: string[] = [];
    while (this.code[this.pos] !== end) args.push(this.one());
    this.byte();
    return "(" + args.join(", ") + ")";
  }

  one(): string {
    const b = this.byte();
    switch (b) {
      case 0x64: return this.prop() + " = " + this.one();
      case 0x00: case 0x01: case 0x48: case 0x33: case 0x6c: return this.prop();
      case 0x45: case 0x1b: return this.fname() + this.seq();
      case 0x46: case 0x1c: case 0x68: return this.ref() + this.seq();
      case 0x14: case 0x5f: case 0x60: case 0x5e: case 0x0f:
        if (b === 0x0f) this.prop();
        return this.one() + " = " + this.one();
      case 0x07: return "unless -> " + this.int() + " if !" + this.one();
      case 0x06: return "goto " + this.int();
      case 0x4c: return "push " + this.int();
      case 0x4f: return "pop if !" + this.one();
      case 0x19: case 0x1a: case 0x12: {
        const target = this.one();
        this.int();
        this.prop();
        return target + "." + this.one();
      }
      case 0x22: case 0x23: return "(" + [this.float(), this.float(), this.float()].join(", ") + ")";
      case 0x31: return "arr " + this.one() + this.seq(50);
      case 0x63: return this.ref() + " " + this.one() + this.seq();
      case 0x69: {
        const n = this.short();
        this.int();
        const cond = this.one(), values: string[] = [];
        for (let i = 0; i < n; i++) {
          const match = this.one();
          this.int();
          values.push(match + " => " + this.one());
        }
        return `switch ${cond} [${values.join(", ")}] else ${this.one()}`;
      }
      case 0x21: return "'" + this.fname() + "'";
      case 0x20: return this.ref();
      case 0x1d: case 0x5b: return String(this.int());
      case 0x24: case 0x2c: return String(this.byte());
      case 0x1e: return String(Number(this.float().toPrecision(5)));
      case 0x1f: {
        const end = this.code.indexOf(0, this.pos);
        ensure(end >= 0, "Unterminated byte string");
        const start = this.advance(end - this.pos + 1);
        return "b'" + this.code.toString("latin1", start, end) + "'";
      }
      case 0x04: return "return " + this.one();
      case 0x2e: case 0x13: case 0x52: case 0x54: case 0x55: return this.ref() + "::" + this.one();
      case 0x42: return this.prop() + "." + this.one();
      case 0x2f: {
        const ref = this.ref();
        this.int();
        return ref + this.seq(48);
      }
      case 0x4e: return "j " + this.one();
      case 0x51: return "iface " + this.one();
      case 0x43: return "let " + this.one() + " = " + this.one();
      case 0x61: return "Bind " + this.fname() + " " + this.one() + " " + this.one();
      case 0x5c: return "Add " + this.one() + " " + this.one();
      case 0x6a: return "delegate " + this.fname();
      case 0x38: return "cast " + this.byte() + " " + this.one();
      case 0x34: {
        const start = this.pos;
        while (this.short() !== 0) { /* consume UTF-16 code units */ }
        return "unicode " + this.code.toString("utf16le", start, this.pos - 2);
      }
      default: {
        const value = constants.get(b);
        ensure(value !== undefined, `Unsupported opcode 0x${b.toString(16)} at ${this.ip - 1}`);
        return value;
      }
    }
  }
}
