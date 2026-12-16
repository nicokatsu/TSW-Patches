import type { Asset } from "./asset";
import { ensure, lookup } from "./binary";
import { decode, type Instruction } from "./vm";

export type Program = Map<string, Map<number, Instruction>>;
export type Value = number | string | boolean | null | string[] | Map<string, number | string>;
export type State = Record<string, Value>;
export type Evaluate = (token: string) => Value;

export function functions(asset: Asset, indices: readonly number[]): Program {
  const program: Program = new Map();
  for (const index of indices) program.set(lookup(asset.exports, index), decode(asset, index));
  return program;
}

const operations = new Map<string, (...args: Value[]) => Value>([
  ["MakeLiteralByte", Number],
  ["Greater_FloatFloat", (a, b) => Number(a) > Number(b)],
  ["Greater_IntInt", (a, b) => Number(a) > Number(b)],
  ["Less_FloatFloat", (a, b) => Number(a) < Number(b)],
  ["Less_IntInt", (a, b) => Number(a) < Number(b)],
  ["LessEqual_FloatFloat", (a, b) => Number(a) <= Number(b)],
  ["NotEqual_ByteByte", (a, b) => a !== b],
  ["EqualEqual_ByteByte", (a, b) => a === b],
  ["EqualEqual_IntInt", (a, b) => a === b],
  ["NotEqual_IntInt", (a, b) => a !== b],
  ["EqualEqual_NameName", (a, b) => a === b],
  ["NotEqual_NameName", (a, b) => a !== b],
  ["EqualEqual_FloatFloat", (a, b) => a === b],
  ["BooleanAND", (a, b) => Boolean(a && b)],
  ["BooleanOR", (a, b) => Boolean(a || b)],
  ["Not_PreBool", a => !a],
  ["FMax", (a, b) => Math.max(Number(a), Number(b))],
  ["FTrunc", a => Math.trunc(Number(a))],
  ["Round", a => {
    const n = Number(a), floor = Math.floor(n);
    return n - floor === 0.5 && floor % 2 === 0 ? floor : Math.round(n);
  }],
  ["Multiply_FloatFloat", (a, b) => Number(a) * Number(b)],
  ["Divide_FloatFloat", (a, b) => Number(a) / Number(b)],
  ["Conv_IntToFloat", Number],
  ["Conv_BoolToFloat", Number],
  ["SelectFloat", (a, b, cond) => cond ? a : b],
  ["Subtract_IntInt", (a, b) => Number(a) - Number(b)],
  ["Subtract_FloatFloat", (a, b) => Number(a) - Number(b)],
  ["Add_IntInt", (a, b) => Number(a) + Number(b)],
  ["Add_FloatFloat", (a, b) => Number(a) + Number(b)],
  ["Array_Length", a => {
    ensure(Array.isArray(a), "Expected array");
    return a.length;
  }],
]);

// Walk back from the final ')' because a component name can also contain parentheses.
function callStart(token: string) {
  let depth = 0, quoted = false;
  for (let i = token.length - 1; i >= 0; i--) {
    const c = token[i];
    if (c === "'") quoted = !quoted;
    if (quoted) continue;
    if (c === ")") depth++;
    if (c === "(" && --depth === 0) return i;
  }
  return -1;
}

// Arguments can include nested calls, switch cases, tuples and quoted names.
function splitArgs(text: string) {
  const result: string[] = [];
  let depth = 0, start = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") quoted = !quoted;
    else if (!quoted) {
      if (c === "(" || c === "[") depth++;
      if (c === ")" || c === "]") depth--;
      if (!depth && c === ",") {
        result.push(text.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  if (text) result.push(text.slice(start).trim());
  return result;
}

type NativeCall = (fn: string, args: string[], val: Evaluate) => Value | void;

// The program comes from re-reading the generated pak. Each mod implements its
// own native calls. Only the decoded control flow and pure operations are shared.
export function execute(program: Program, fn: string, state: State, local: State,
  limit: number, native: NativeCall): State {
  const ops = lookup(program, fn);
  const stack: number[] = [];
  function val(token: string): Value {
    if (Object.hasOwn(local, token)) return local[token];
    if (Object.hasOwn(state, token)) return state[token];
    if (token === "true" || token === "false") return token === "true";
    if (token === "null") return null;
    if (token.startsWith("'")) return token.slice(1, -1);
    if (/^-?\d/.test(token)) return Number(token);
    if (token.startsWith("switch ")) {
      const match = /^switch (\w+) \[false => (\w+), true => (\w+)\] else \w+$/.exec(token);
      ensure(match, `Unrecognized switch: ${token}`);
      return val(val(match[1]) ? match[3] : match[2]);
    }
    const open = callStart(token);
    ensure(open > 0 && token.endsWith(")"), `Unresolved ${token} in ${fn}`);
    const name = token.slice(0, open);
    const args = splitArgs(token.slice(open + 1, -1));
    const op = operations.get(name.slice(name.lastIndexOf(".") + 1));
    if (op) return op(...args.map(val));
    return native(name, args, val) ?? null;
  }

  let ip = 0;
  for (let step = 0; step < limit; step++) {
    const { text, next, target } = lookup(ops, ip);
    ip = next;
    if (text.startsWith("return")) return local;
    if (text.startsWith("push ")) stack.push(target!);
    else if (text.startsWith("goto ")) ip = target!;
    else if (text.startsWith("pop")) {
      if (text === "pop" || !val(text.slice(text.indexOf("!") + 1))) {
        const dest = stack.pop();
        ensure(dest !== undefined, `Empty execution stack in ${fn}`);
        ip = dest;
      }
    } else if (text.startsWith("unless ")) {
      if (!val(text.slice(text.indexOf("!") + 1))) ip = target!;
    } else {
      const equals = text.indexOf(" = ");
      if (equals < 0) val(text);
      else {
        const name = text.slice(0, equals);
        const vars = Object.hasOwn(state, name) ? state : local;
        vars[name] = val(text.slice(equals + 3));
      }
    }
  }
  throw new Error(`No return in ${fn} after ${limit} steps`);
}
