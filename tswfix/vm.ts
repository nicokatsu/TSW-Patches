import { bytes, ensure, i32, join, lookup } from "./binary";
import { Reader, type ScriptAsset } from "./decoder";

const branches = new Set([6, 7, 0x4c]); // Jump, JumpIfNot, PushExecutionFlow
type Label = string | number;

function script(asset: ScriptAsset, index: number) {
  const raw = lookup(asset.raw, index);
  for (let p = 0; p < raw.length - 20; p++) {
    const memory = raw.readUInt32LE(p), size = raw.readUInt32LE(p + 4);
    if (size === raw.length - p - 20 && memory > 0 && memory <= size * 2) {
      return { before: raw.subarray(0, p), code: raw.subarray(p + 8, -12), after: raw.subarray(-12), memory };
    }
  }
  throw new Error(`No script for ${asset.exports.get(index)}`);
}

export interface Instruction {
  text: string;
  next: number;
  raw: Buffer;
  target?: number;
}

export function decode(asset: ScriptAsset, index: number) {
  const { code, memory } = script(asset, index);
  const reader = new Reader(asset, code);
  const instructions = new Map<number, Instruction>();
  let text = "";
  while (reader.pos < code.length) {
    const { ip, pos } = reader;
    text = reader.one();
    const raw = code.subarray(pos, reader.pos);
    if (text.startsWith("SetJumperCableParameterOnActiveCable(switch")) {
      for (const [at, expected] of [[12, reader.ip - 3], [34, ip + 43], [56, ip + 57]]) {
        ensure(raw.readUInt32LE(at) === expected, `Bad switch at ${ip}`);
      }
    }
    const target = branches.has(raw[0]) ? raw.readUInt32LE(1) : undefined;
    instructions.set(ip, { text, next: reader.ip, raw, target });
  }
  const name = asset.exports.get(index);
  ensure(reader.ip === memory && text === "end", `Invalid script size in ${name}`);
  for (const { target } of instructions.values()) {
    ensure(target === undefined || instructions.has(target), `Invalid target ${target} in ${name}`);
  }
  return instructions;
}

export function opSize(asset: ScriptAsset, op: Buffer) {
  const reader = new Reader(asset, op);
  reader.one();
  ensure(reader.pos === op.length, "Expected exactly one VM operation");
  return reader.ip;
}

export class Code {
  readonly ops: Map<number, Instruction>;
  private readonly sequence: { op: Buffer; dest?: Label }[] = [];
  private readonly labels = new Map<Label, number>();
  end = 0;

  constructor(readonly asset: ScriptAsset, readonly index: number) {
    this.ops = decode(asset, index);
  }

  raw(ip: number) { return lookup(this.ops, ip).raw; }

  label(name: Label) {
    ensure(!this.labels.has(name), `Duplicate label ${name}`);
    this.labels.set(name, this.end);
  }

  add(input: Buffer | number, dest?: Label) {
    const op = typeof input === "number" ? this.raw(input) : input;
    ensure(branches.has(op[0]) === (dest !== undefined), "Missing or spurious branch target");
    this.sequence.push({ op, dest });
    this.end += opSize(this.asset, op);
  }

  copy(ip: number) {
    this.label(ip);
    const { raw, target } = lookup(this.ops, ip);
    this.add(raw, target);
  }

  jump(dest: Label) { this.add(join(bytes(6), i32(0)), dest); }
  jfalse(condition: Buffer, dest: Label) { this.add(join(bytes(7), i32(0), condition), dest); }

  finish(appendReturn = false) {
    if (appendReturn) {
      this.label("ret");
      this.add(bytes(4, 11));
      this.add(bytes(0x53));
    }
    const output = Buffer.concat(this.sequence.map(({ op, dest }) => dest === undefined ? op :
      join(op.subarray(0, 1), i32(lookup(this.labels, dest)), op.subarray(5))));
    const { before, after } = script(this.asset, this.index);
    return join(before, i32(this.end, output.length), output, after);
  }
}
