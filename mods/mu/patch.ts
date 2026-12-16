import { deepStrictEqual } from "node:assert/strict";
import type { Asset } from "../../tswfix/asset";
import { bytes, ensure, i32, join } from "../../tswfix/binary";
import type { Names } from "../../tswfix/model";
import { Code, decode, opSize } from "../../tswfix/vm";

export const RVM = "CL70_FL_RVM";
export const DRIVER = "BP_CL70_FL_DriverAI";
export const FUNCTIONS = { [RVM]: [215, 219, 220, 222, 231, 232, 233, 234], [DRIVER]: [24, 27] };
const BINDINGS = {
  "FuelPump (FuseControl)|None": 13, "EngineRun (FuseControl)|None": 12,
  "GeneratorField|None": 6, "Reverser|IsForward": 2, "Reverser|IsReverse": 3,
  "EngineStop|None": 9, "Sand|None": 7, "LocalControl (FuseControl)|None": 0,
};
export const SUPPORT = [
  ["LocalControl (FuseControl)", 0], ["FuelPump (FuseControl)", 13],
  ["EngineRun (FuseControl)", 12], ["GeneratorField", 6],
] as const;
const pinPrefix = "UK_E006_27WayPins::NewEnumerator";

function number(value: number) {
  const op = Buffer.alloc(5);
  op[0] = 0x1e;
  op.writeFloatLE(value, 1);
  return op;
}

function literal(op: Buffer, oldPin: number, newPin: number) {
  ensure(op.subarray(-3).equals(bytes(0x24, oldPin, 0x16)), `Expected literal pin ${oldPin}`);
  return join(op.subarray(0, -2), bytes(newPin, 0x16));
}

export function bindings(asset: Asset) {
  const front = asset.piece(407);
  ensure(front.length === 2698 && front.readInt32LE(95) === 8, "Bad HID map");
  const result: Record<string, number> = {};
  for (let at = 148; at < 148 + 8 * 314; at += 314) {
    const [control, value, pin] = [74, 156, 238].map(i => asset.name(front, at + i));
    ensure(pin.startsWith(pinPrefix) && front[at + 304] === 1, "Bad HID pin");
    result[control + "|" + value] = Number(pin.slice(pinPrefix.length));
  }
  return result;
}

class MultipleWorking {
  private readonly names: string[];
  private readonly changes = new Map<number, Buffer>();

  constructor(private asset: Asset, private core: Names) {
    this.names = [...asset.names];
  }

  private replace(old: string, name: string) {
    const index = this.asset.names.indexOf(old);
    ensure(index >= 0 && this.core.has(name) && !this.names.includes(name), `Cannot replace ${old} with ${name}`);
    this.names[index] = name;
  }

  private ref(name: string) {
    if (!this.names.includes(name)) {
      ensure(this.core.has(name), `No game name for ${name}`);
      this.names.push(name);
    }
    return i32(this.names.indexOf(name), 0);
  }

  private finish(code: Code) {
    this.changes.set(code.index, code.finish(true));
  }

  private cables() {
    this.replace("US_Standard27Pin", "UK_E006_27Way");
    this.replace("/Game/Core/Cables/US_Standard27Pin", "/Game/Core/Cables/UK_E006_27Way");
    for (const [old, pin] of [[8, 13], [9, 12], [4, 6], [6, 2], [5, 3], [19, 9], [14, 7]]) {
      this.replace("E_US_Standard27Pin::NewEnumerator" + old, pinPrefix + pin);
    }
    // Keep Group9 and the rear component. Only the front contains HID bindings.
    const back = this.asset.piece(406), front = this.asset.piece(407);
    ensure(back.length === 141 && front.length === 2384 && back.subarray(0, 62).equals(front.subarray(0, 62)),
      "Unexpected cable components");
    ensure(front.readInt32LE(58) === -235 && front.subarray(148, 156).equals(this.ref("VirtualHIDComponent")) &&
      front.readInt32LE(95) === 7, "Unexpected original cable layout");
    const binding = Buffer.from(front.subarray(148, 462));
    ensure(binding.subarray(74, 82).equals(this.ref("FuelPump (FuseControl)")) &&
      binding.subarray(238, 246).equals(this.ref(pinPrefix + 13)), "Fuel pump binding moved");
    this.ref("LocalControl (FuseControl)").copy(binding, 74);
    this.ref(pinPrefix + 0).copy(binding, 238);
    ensure(binding[278] === 0 && binding[304] === 1, "Unexpected binding flags");
    const changed = join(front.subarray(0, 2346), binding, front.subarray(2346));
    for (const offset of [78, 115]) changed.writeInt32LE(front.readInt32LE(offset) + binding.length, offset);
    changed.writeInt32LE(8, 95);
    this.changes.set(407, changed);
  }

  private context(template: Buffer, inner: Buffer) {
    return join(template.subarray(0, 18), i32(opSize(this.asset, inner)), template.subarray(22, 30), inner);
  }

  private traction(receive: Code, method: number, arg: Buffer) {
    const template = receive.raw(method);
    ensure(template[30] === 0x45, "Unexpected traction call");
    return this.context(template, join(template.subarray(30, 39), arg, bytes(0x16)));
  }

  private receive(code: Code) {
    for (const ip of [0, 11, 75, 102, 136, 155]) code.add(ip);
    const cases = [[9, 841], [6, 893], [4, 943], [3, 993], [2, 1043],
      [13, 1093], [12, 1143], [7, 1243]];
    for (const [pin, target] of cases) {
      code.add(literal(code.raw(201), 0, pin));
      code.add(232, target);
    }
    code.jump("ret");
    code.label(841);
    code.add(841, "ret");
    code.add(855);
    code.jump("ret");
    for (const [, ip] of cases.slice(1)) {
      code.label(ip);
      if (ip === 943) {
        const value = this.asset.call("Multiply_FloatFloat", code.raw(ip).subarray(39, -1), number(0.125));
        code.add(this.traction(code, ip, value));
      } else code.add(ip);
      code.jump("ret");
    }
    this.finish(code);
  }

  private refreshSupport(code: Code, cable: Code) {
    const send = cable.raw(82);
    const template = new Code(this.asset, 231).raw(0).subarray(34);
    const temp = code.raw(223).subarray(1, 17);
    ensure(send[30] === 0x1c && template[0] === 0x19 && template[38] === 0x1c &&
      template.subarray(6, 14).equals(this.ref(SUPPORT[0][0])) && temp.subarray(-4).equals(i32(233)),
      "Support signal template moved");
    // Only the master refreshes the four live switches before sending the notch.
    code.jfalse(cable.raw(0).subarray(5), "refreshed");
    for (const [control, pin] of SUPPORT) {
      const read = join(template.subarray(0, 6), this.ref(control), template.subarray(14, 22), temp, template.subarray(38));
      ensure(read.readInt32LE(18) === opSize(this.asset, read.subarray(38)), "Incorrect getter skip");
      code.add(join(code.raw(223).subarray(0, 34), read));
      const inner = join(send.subarray(30, 35), bytes(0x24, pin), code.raw(223).subarray(17, 34), bytes(0x16));
      code.add(this.context(send, inner));
    }
    code.label("refreshed");
  }

  private transmit(cable: Code, reduction: Code) {
    const code = new Code(this.asset, 233);
    const pcs = reduction.raw(30);
    for (const [ip, { raw: op }] of code.ops) {
      if (ip >= 647) break;
      code.label(ip);
      if (ip === 68) this.refreshSupport(code, cable);
      if ([54, 355, 414].includes(ip)) code.add(ip, "ret");
      else if (ip === 122) code.add(ip, 360);
      else if (ip === 159 || ip === 451) {
        // Keep traction lock and test PCS when the lock is clear.
        code.add(ip);
        const lock = op.subarray(39, -1);
        code.jfalse(lock, "pcs" + ip);
        code.jump(ip + 45);
        code.label("pcs" + ip);
        code.add(join(pcs.subarray(0, 39), lock, bytes(0x16)));
      } else if (ip === 223 || ip === 515) {
        ensure(op[0] === 0x0f, "Unexpected notch assignment");
        code.add(join(op.subarray(0, 34), this.asset.call("Multiply_FloatFloat", op.subarray(34), number(8))));
      } else if (ip === 286 || ip === 578) {
        // Relocate both case targets and the switch end in VM address space.
        const changed = literal(op, 5, 4);
        ensure(changed[9] === 0x69, "Not a switch");
        for (const at of [12, 34, 56]) {
          const target = changed.readUInt32LE(at);
          ensure(ip < target && target < ip + 69, "Switch target moved");
          changed.writeUInt32LE(target + code.end - ip, at);
        }
        code.add(changed);
      } else code.add(ip);
    }
    this.finish(code);
  }

  private localBraking(receive: Code, cable: Code, reduction: Code) {
    // UK E006 has no equivalent wires for dynamic braking or power reduction.
    const code = new Code(this.asset, 222);
    code.add(0);
    code.add(38);
    code.add(72, "clear");
    code.jfalse(cable.raw(0).subarray(5), "clear");
    code.add(86);
    const setup = this.asset.call("Greater_FloatFloat", code.raw(149).subarray(9, -3), number(0.5));
    code.add(this.traction(receive, 1193, setup));
    code.add(174);
    code.add(this.traction(receive, 1262, code.raw(237).subarray(9, -3)));
    code.jump("ret");
    code.label("clear");
    code.add(this.traction(receive, 1193, bytes(0x28)));
    code.add(this.traction(receive, 1262, number(0)));
    this.finish(code);
    reduction.add(30);
    reduction.add(75);
    reduction.add(this.traction(receive, 791, reduction.raw(112).subarray(-18, -1)));
    this.finish(reduction);
  }

  private sanding() {
    const line = new Code(this.asset, 215);
    line.add(0);
    line.add(literal(line.raw(37), 17, 7));
    this.finish(line);
    const code = new Code(this.asset, 220);
    for (const [ip, { raw }] of code.ops) {
      if (ip >= 566) break;
      if (ip === 11 || ip === 41) code.add(literal(raw, ip === 11 ? 3 : 17, 7));
      else if (ip === 475) code.add(ip, 530);
      else if (ip === 525) code.jump("ret");
      else {
        code.label(ip);
        code.add(raw);
      }
    }
    this.finish(code);
  }

  private radio() {
    const init = new Code(this.asset, 24);
    const jumps: Record<number, string | number> = { 0: "ret", 273: 392, 461: 139 };
    for (const [ip, { raw }] of init.ops) {
      if (ip >= 466) break;
      init.label(ip);
      if (ip === 47) {
        ensure(raw.subarray(-9).equals(bytes(36, 6, 36, 7, 36, 5, 36, 17, 50)), "AI array moved");
        init.add(join(raw.subarray(0, -9), bytes(36, 3, 36, 2, 36, 4, 36, 7, 50)));
      } else init.add(ip, jumps[ip]);
    }
    this.finish(init);
    const code = new Code(this.asset, 27);
    for (const ip of [0, 23, 37, 101, 128]) code.add(ip, ip === 23 ? "ret" : undefined);
    const cases = [[4, 449], [3, 479], [2, 509], [7, 803]];
    for (const [pin, target] of cases) {
      code.add(literal(code.raw(174), 5, pin));
      code.add(205, target);
    }
    code.jump("ret");
    for (const [, ip] of cases) {
      code.label(ip);
      if (ip === 449) {
        const op = code.raw(ip);
        ensure(op.subarray(9, 11).equals(bytes(0x24, 3)), "AI throttle call moved");
        code.add(join(op.subarray(0, 11), this.asset.call("Divide_FloatFloat", op.subarray(11, -1), number(8)), bytes(0x16)));
      } else code.add(ip);
      code.jump("ret");
    }
    this.finish(code);
  }

  run(key: string) {
    this.replace("E_US_Standard27Pin", "UK_E006_27WayPins");
    this.replace("/Game/Core/Cables/E_US_Standard27Pin", "/Game/Core/Cables/UK_E006_27WayPins");
    ensure(key === RVM || key === DRIVER, `Unsupported blueprint: ${key}`);
    if (key === DRIVER) this.radio();
    else {
      this.cables();
      const receive = new Code(this.asset, 219), cable = new Code(this.asset, 232);
      const reduction = new Code(this.asset, 234);
      this.receive(receive);
      this.transmit(cable, reduction);
      this.localBraking(receive, cable, reduction);
      this.sanding();
    }
    const expected = key === RVM ? [215, 219, 220, 222, 233, 234, 407] : [24, 27];
    deepStrictEqual(new Set(this.changes.keys()), new Set(expected), "Unexpected change set");
    const result = this.asset.rebuild(this.names, this.core, this.changes);
    for (const index of FUNCTIONS[key]) decode(result, index);
    if (key === RVM) {
      deepStrictEqual(bindings(result), BINDINGS, "HID mapping changed");
      ensure(result.body.toString("latin1").split("Power Handle\0").length === 3 && !result.body.includes("MUv3"),
        "Release must retain both original throttle labels");
    }
    return result;
  }
}

export function patch(key: string, asset: Asset, names: Names) {
  return new MultipleWorking(asset, names).run(key);
}
