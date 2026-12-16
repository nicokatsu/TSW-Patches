import type { Asset } from "../../tswfix/asset";
import { bytes, ensure, i32, join } from "../../tswfix/binary";
import type { Names } from "../../tswfix/model";
import { Code, decode } from "../../tswfix/vm";

export const AUDIO = "BP_CRG_DB_BR145_BSAAS";
export const FUNCTIONS = [9, 10, 13, 14, 31, 42, 43];
const buttons = ["isOverridePressed", "isAcknowledgePressed"];

function heldState(asset: Asset, names: string[]) {
  function field(name: string, owner: number) {
    const index = names.indexOf(name);
    ensure(index >= 0, `Unknown name ${name}`);
    return i32(1, index, 0, owner);
  }
  const instance = (name: string, owner = 44) => join(bytes(1), field(name, owner));
  // Audio edges can arrive after release. Read the corresponding live button.
  const live = (name: string) =>
    join(bytes(0x19), instance("PZBService"), i32(9), field(name, -41), instance(name, -41));

  const c = new Code({ ...asset, names }, 31);
  const call = asset.call.bind(asset);
  ensure(c.raw(0).subarray(18).equals(call("BooleanOR", instance("OverridePressed"),
    instance("AcknowledgePressed"))), "Hold test changed");
  c.jfalse(call("IsValid", instance("PZBService")), "invalid");
  c.add(join(c.raw(0).subarray(0, 18), call("BooleanOR",
    call("BooleanAND", instance("OverridePressed"), live(buttons[0])),
    call("BooleanAND", instance("AcknowledgePressed"), live(buttons[1])))));
  c.copy(38);
  c.jump(57);
  c.label("invalid");
  c.add(join(c.raw(38).subarray(0, 18), bytes(0x28)));
  c.copy(57);
  c.copy(59);
  return c.finish();
}

function queue(asset: Asset) {
  const c = new Code(asset, 9);
  for (const ip of c.ops.keys()) if (ip < 1545) c.copy(ip);
  ensure(c.raw(1436)[0] === 7 && c.raw(1436).readUInt32LE(1) === 2782, "ZBF branch moved");
  ensure(c.raw(1130).subarray(18, 23).equals(join(bytes(0x68), i32(-273))) &&
    c.raw(1673).subarray(18, 23).equals(join(bytes(0x68), i32(-279))), "ZBF queue tests moved");
  const count = c.raw(1130).subarray(23, 40);
  ensure(count.equals(c.raw(1673).subarray(23, 40)), "Queue references diverged");
  const positive = c.raw(1130).subarray(1, 18), held = c.raw(1507).subarray(1, 18);
  c.jfalse(asset.call("Less_IntInt", count, join(bytes(0x1d), i32(100))), "legacy");
  c.jfalse(positive, "held");
  c.jump(2958);

  // Clear the obsolete >=100 repeat marker and count before testing the hold.
  c.label("legacy");
  c.add(join(c.raw(1914).subarray(0, -1), bytes(0x28)));
  c.add(join(c.raw(1925).subarray(0, -4), i32(0)));
  c.add(1948);
  c.add(1979);
  c.label("held");
  c.add(join(bytes(0x4f), held));
  for (const ip of c.ops.keys()) if (ip >= 2038) c.copy(ip);
  return c.finish();
}

export function patch(key: string, asset: Asset, names: Names) {
  ensure(key === AUDIO, `Unsupported blueprint: ${key}`);
  ensure(asset.imports.get(-41) === "PZB_Service_V3_C", "Service import changed");
  ensure(buttons.every(k => names.has(k) && !asset.names.includes(k)), "Unexpected PZB service names");
  const expanded = [...asset.names, ...buttons];
  const changes = new Map([[9, queue(asset)], [31, heldState(asset, expanded)]]);
  const result = asset.rebuild(expanded, names, changes);
  for (const index of FUNCTIONS) decode(result, index);
  return result;
}
