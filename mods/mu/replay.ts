import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join } from "node:path";
import { Asset, nameTable } from "../../tswfix/asset";
import { ensure, lookup, safeNumber } from "../../tswfix/binary";
import { dlcPath } from "../../tswfix/build";
import { CORE, type Assets } from "../../tswfix/model";
import { withPak, type Pak } from "../../tswfix/pak";
import { execute, functions, type Program, type State, type Value } from "../../tswfix/replay";
import { DRIVER, FUNCTIONS, RVM, SUPPORT, bindings } from "./patch";

interface Lead {
  lead: Program;
  binds: Record<string, number>;
  driver: Program;
}

interface Pair extends Lead {
  receiver: Program;
  traction: Program;
}

interface Options {
  lock?: boolean;
  pcs?: boolean;
  lock66?: boolean;
  gen?: boolean;
  emerg?: boolean;
  isol?: boolean;
  master?: boolean;
}

class Sim {
  readonly state: State;
  readonly controls: Record<string, boolean>;
  cable = new Map<number, number>();
  readonly outputs: State = {};
  readonly radio = new Map<number, Value>();
  readonly local: State = {};
  speed = 0;
  pcs: boolean;

  constructor(readonly program: Lead | Pair, readonly cab: number, public notch: number,
    direction: number, readonly options: Options = {}) {
    const { master = true, gen = true, isol = false, emerg = false, pcs = false } = options;
    this.pcs = pcs;
    this.state = {
      CanContinue: true, bFuse_FuelPump: true, bGeneratorField: false, bEngineRun: false,
      bFuelPumpControl: false, bIsolated: isol, bEmergency: emerg, bSlowSpeedEnabled: false,
      SlowSpeedTargetMPH: 0, ReverserPosition: 0, ThrottleInputValue: 0,
      "JumperCable_F.bIsMaster": master, "JumperCable_B.bIsMaster": false, bMasterUnit: true,
    };
    this.controls = {
      "LocalControl (FuseControl)": master, "FuelPump (FuseControl)": true,
      "EngineRun (FuseControl)": true, GeneratorField: gen,
    };
    const initial: Record<string, boolean> = {
      "Reverser|IsForward": direction === 1, "Reverser|IsReverse": direction === -1,
      "GeneratorField|None": gen, "EngineRun (FuseControl)|None": true,
      "FuelPump (FuseControl)|None": true, "LocalControl (FuseControl)|None": master,
    };
    for (const [name, pin] of Object.entries(program.binds)) this.cable.set(pin, Number(initial[name] ?? false));
  }

  run(code: Program, fn: string, local: State = {}): void {
    const traction = "traction" in this.program ? this.program.traction : undefined;
    execute(code, fn, this.state, local, 200, (f, a, val) => {
      if (f.endsWith(".GetCurrentOutputValue")) {
        const control = f.split(".")[0];
        ensure(control in this.controls, `Unknown control ${control}`);
        return Number(this.controls[control]);
      }
      if (f.endsWith("Throttle.GetCurrentValueByConverterID")) {
        assert.equal(a[0], "'ThrottlePower'");
        assert.equal(f[0], this.cab === 1 ? "F" : "B");
        return this.notch / 8;
      }
      if (f.endsWith(".GetIncomingParameterMaxFloat") || f.endsWith(".GetIncomingParameterMaxInt")) {
        return this.cable.get(Number(val(a[0]))) ?? val(a[1]);
      }
      if (f.endsWith(".GetIncomingParameterAnySet")) return (this.cable.get(Number(val(a[0]))) ?? 0) > 0.5;
      if (f.startsWith("TractionSimulation.")) {
        this.local[f.split(".")[1]] = val(a[0]);
        return;
      }
      if (f.startsWith("Class66_TractionSystem.")) {
        ensure(traction, "Missing Class 66 traction system");
        this.run(traction, f.split(".")[1], { newValue: val(a[0]) });
        return;
      }
      if (f.startsWith("SetSimulationNodeParameterAs")) {
        this.outputs[a[1]] = val(a[2]);
        return;
      }
      switch (f) {
        case "WhichCabIsActive": local[a[0]] = this.cab; return;
        case "LocomotiveConditionManager.GetTractionLock": local[a[0]] = !!this.options.lock; return;
        case "PCS.IsOpen": local[a[0]] = this.pcs; return;
        case "TractionLockManager.GetIsLocked": local[a[0]] = !!this.options.lock66; return;
        case "GetFuseStates":
          if (traction?.has(f)) this.run(traction, f);
          local[a[0]] = this.state.CanContinue;
          return;
        case "SetJumperCableParameterOnActiveCable":
          this.run(this.program.lead, f, { TargetValue: val(a[0]), ParameterID: val(a[1]) });
          return;
        case "JumperCable_F.SetOutgoingParameterAsFloat":
          this.cable.set(Number(val(a[0])), Number(val(a[1])));
          return;
        case "JumperCable_F.ResetOutgoingParameter":
          this.cable.delete(Number(val(a[0])));
          return;
        case "GetValidValue":
          assert.equal(a[0], "UK_E006_27WayPins");
          return val(a[1]);
        case "UpdateThrottle": case "UpdateReverser":
          ensure(code === traction, `Unexpected call to ${f}`);
          this.run(traction, f);
          return;
        case "SpeedSetModifier": local[a[a.length - 1]] = val(a[2]); return;
        case "BroadcastRadioMessage": this.radio.set(Number(val(a[0])), val(a[1])); return;
        case "GetSimulationNodeParameterAsFloatByRef": return this.speed;
        case "AutomaticBrake.GetCurrentValueByConverterID": {
          const id = val(a[0]);
          ensure(id === "IsDynamicBrake" || id === "DynamicBrakePower", `Unknown brake input: ${id}`);
          return id === "IsDynamicBrake" ? 1 : 0.625;
        }
        case "BP_AWS_TPWS_Service.SetCabIsActive": case "BP_EM2000_Storage.SetOPMode":
        case "OnThrottleChanged__DelegateSignature OnThrottleChanged": return;
        default: throw new Error(`Unsupported MU call ${f} in ${fn}`);
      }
    });
  }

  drive() {
    this.run(this.program.lead, "UpdateTractionMU");
    if ("receiver" in this.program) this.receive();
    for (const pin of [4, 6, 2, 3, 12, 13]) {
      this.run(this.program.lead, "HandleIncomingParameterChange", { InParameterID: pin });
      this.run(this.program.driver, "OnIncomingCableParameterChanged", { ParameterID: pin });
    }
    return this.throttle();
  }

  receive() {
    ensure("receiver" in this.program, "Receiver missing");
    for (const fn of ["UpdateMUCable", "SetEngineRun", "SetFuelPumpControl",
      "SetGeneratorField", "UpdateDirection", "UpdateThrottle"]) this.run(this.program.receiver, fn);
  }

  throttle() {
    return [this.outputs.Simulation_ThrottleInput_ThrottleInput ?? 0,
      this.outputs.Simulation_ThrottleControl_FieldWindingsConnected ?? false] as const;
  }
}

const receivers = {
  "CL-Aggregates": [
    ["RVM_CLA_EWS_Class66", [229, 230, 238, 239, 257, 258]],
    ["BP_CLA_EWS_Class66_TractionSystem", [37, 38, 39, 40, 41, 42, 43]],
  ],
  EastCoastway: [
    ["RVM_DBS_Class66", [237, 238, 246, 247, 265, 266]],
    ["BP_PBD_DB_Class66_TractionSystem", [37, 38, 39, 40, 41, 42, 43, 45]],
  ],
} as const;

function receiver(pak: Pak, [name, indices]: readonly [string, readonly number[]]) {
  const keys = [...pak.files.keys()].filter(k => k.endsWith("/" + name + ".uasset"));
  ensure(keys.length === 1, `Expected exactly one receiver asset named ${name}`);
  const asset = new Asset(pak.get(keys[0]), pak.get(keys[0].slice(0, -7) + ".uexp"));
  if (name.startsWith("RVM_")) {
    for (const side of ["F", "B"]) {
      const entry = [...asset.exports].find(([, v]) => v === `JumperCable_${side}_GEN_VARIABLE`);
      ensure(entry, `Missing cable ${side}`);
      const pinType = asset.piece(entry[0]).readInt32LE(58);
      ensure(asset.objects.get(pinType) === "UK_E006_27Way", "Different Class 66 cable");
    }
  }
  return functions(asset, indices);
}

type Rules = Map<number, [number | undefined, number | undefined]>;

function readRules(content: string) {
  return withPak(join(content, "Paks", CORE), core => {
    const base = "TS2Prototype/Content/Core/Cables/UK_E006_27Way";
    const names = [...nameTable(core.get(base + ".uasset")).keys()];
    const pinNames = [...nameTable(core.get(base + "Pins.uasset")).keys()];
    const values = core.get(base + "Pins.uexp"), cable = core.get(base + ".uexp");
    const count = values.readInt32LE(45), start = values.length - 5 - 16 * (count + 1);
    const pins = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      const pos = start + 16 * i;
      pins.set(pinNames[values.readInt32LE(pos)], safeNumber(values.readBigInt64LE(pos + 8)));
    }
    const name = (at: number) => names[cable.readInt32LE(at)];
    const rules: Rules = new Map();
    for (let at = 115; at < cable.length - 280; at += 304) {
      ensure(name(at) === "ID", "Unknown cable rule structure");
      const pin = pins.get(name(at + 74));
      if (pin !== undefined) rules.set(pin, [pins.get(name(at + 190)), pins.get(name(at + 280))]);
    }
    assert.deepEqual(rules.get(2), [3, 3], "Unexpected reverser remapping");
    assert.deepEqual(rules.get(3), [2, 2], "Unexpected reverser remapping");
    return rules;
  });
}

const flags = [false, true];
function* settings() {
  for (const cab of [1, 2]) for (let notch = 0; notch <= 8; notch++) for (const direction of [-1, 1]) {
    yield { cab, notch, direction };
  }
}

function testPair(program: Pair, rules: Rules, dlc: string) {
  function transfer(line: Map<number, number>, side: number) {
    const out = new Map<number, number>();
    for (const [pin, value] of line) out.set(rules.get(pin)?.[side] || pin, value);
    return out;
  }

  // The EastCoastway stock UpdateThrottle has no GetIsLocked call.
  const blocked: Options = { lock: true, pcs: true, gen: false, emerg: true, isol: true, master: false };
  if (dlc === "CL-Aggregates") blocked.lock66 = true;
  let interlocks = 0, transitions = 0;
  for (const { cab, notch, direction } of settings()) {
    for (const [flag, value] of Object.entries(blocked)) {
      const sim = new Sim(program, cab, notch, direction, { [flag]: value });
      const [throttle, field] = sim.drive();
      assert(!(Number(throttle) > 0 && field), `${dlc} ${flag} ${cab} ${notch} ${direction}`);
      if (["pcs", "lock", "master"].includes(flag)) assert.equal(sim.cable.get(4) ?? 0, 0);
      interlocks++;
    }
  }
  for (const cab of [1, 2]) for (const direction of [-1, 1]) {
    for (const reverse of flags) for (const missing of flags) {
      const sim = new Sim(program, cab, 0, direction);
      const outgoing = sim.cable;
      for (const notch of [0, 1, 2, 3, 4, 5, 6, 7, 8, 4, 1, 0]) {
        sim.cable = outgoing;
        if (missing) for (const [, pin] of SUPPORT) outgoing.delete(pin);
        sim.notch = notch;
        sim.run(program.lead, "UpdateTractionMU");
        assert.equal(outgoing.get(4), notch);
        const line = transfer(transfer(outgoing, 0), 1);
        sim.cable = reverse ? transfer(line, 0) : line;
        sim.receive();
        assert.deepEqual(sim.throttle(), [notch / 8, true]);
        assert.equal(sim.state.ReverserPosition, direction * (reverse ? -1 : 1));
        assert(sim.state.bEngineRun && sim.state.bFuelPumpControl);
        assert(sim.outputs.Simulation_PBLControlModule_MUCableEnergised);
        transitions++;
      }
    }
  }
  for (const [control, pin] of SUPPORT.slice(1)) {
    const sim = new Sim(program, 1, 4, 1);
    sim.controls[control] = false;
    sim.run(program.lead, "UpdateTractionMU");
    assert.equal(sim.cable.get(pin), 0);
    sim.receive();
    if (pin === 12 || pin === 6) assert(!sim.throttle()[1]);
  }
  console.log(`${dlc} replay PASS: ${transitions} notch transitions, ${interlocks} interlocks, 3 support switch-off cases`);
}

export function replay(content: string, assets: Assets, requireReceivers: boolean) {
  const rvm = lookup(assets, RVM);
  const program: Lead = {
    lead: functions(rvm, FUNCTIONS[RVM]), binds: bindings(rvm),
    driver: functions(lookup(assets, DRIVER), FUNCTIONS[DRIVER]),
  };
  for (const { cab, notch, direction } of settings()) {
    const sim = new Sim(program, cab, notch, direction);
    sim.drive();
    assert.equal(sim.cable.get(4), notch);
    assert.equal(sim.local.SetPowerInput, notch / 8);
    assert.equal(sim.local.SetForward, direction === 1);
    assert.equal(sim.local.SetReverse, direction === -1);
    assert(sim.local.SetEngineRun && sim.local.SetGeneratorField && sim.local.SetFuelPumpControl);
    assert.equal(sim.radio.get(3), notch / 8);
    // DriverAI broadcasts IncomingParameterMaxFloat, unlike the local boolean setters.
    assert.equal(sim.radio.get(1), Number(direction === 1));
    assert.equal(sim.radio.get(2), Number(direction === -1));
  }
  for (const speed of [0, 17.8, 18, 25]) for (const master of flags) {
    const sim = new Sim(program, 1, 0, 1, { master });
    sim.speed = speed;
    const before = new Map(sim.cable);
    sim.run(program.lead, "UpdateDynamicBrakeMU");
    const active = master && speed > 17.88;
    assert.equal(sim.local.SetDynamicBrakeSetup, active);
    assert.equal(sim.local.SetDynamicBrakeInput, active ? 0.625 : 0);
    for (const pcs of flags) {
      sim.pcs = pcs;
      sim.run(program.lead, "UpdatePowerReductionMU");
      assert.equal(sim.local.SetPowerReduction, Number(pcs));
    }
    assert.deepEqual(sim.cable, before);
  }
  console.log("Class 70 replay PASS: 36 cab/direction/notch cases, 8 local brake cases");
  const rules = readRules(content);
  for (const [dlc, [model, traction]] of Object.entries(receivers)) {
    const path = dlcPath(content, dlc);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile() && !requireReceivers) {
      console.log(`SKIP: ${dlc} not installed`);
      continue;
    }
    const pair = withPak(path, pak => ({
      ...program, receiver: receiver(pak, model), traction: receiver(pak, traction),
    }));
    testPair(pair, rules, dlc);
  }
}
