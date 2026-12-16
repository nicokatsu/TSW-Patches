import assert from "node:assert/strict";
import { ensure, lookup } from "../../tswfix/binary";
import type { Assets } from "../../tswfix/model";
import { execute, functions, type Program, type State } from "../../tswfix/replay";
import { AUDIO, FUNCTIONS } from "./patch";

const buttons = ["Override", "Acknowledge"];
const cues = ["SIFA", "ZBF", "STO", "AFB", "ZWB"];
const flags = [false, true];

class Voice {
  readonly play: string[] = [];
  readonly counts = new Map<string, number | string>(cues.map(k => [k, 0]));
  readonly state: State = {
    OverridePressed: false, AcknowledgePressed: false, ZBF_Is_Looping: false,
    LastZBFPlayCount: 0, TotalPlayCount: 0, PZBButtonDuration: 0, GenericDelay: 0, GenericDelayDefault: 1,
    SoundOrderArray: ["SIFA", "ZWB", "ZBF", "STO", "AFB"], SoundCuePlayCountMap: this.counts,
    SoundCueMap: new Map(cues.map(k => [k, k])), SoundCueID_B: 0, SoundCueID_F: 0,
    PZBService: true, "PZBService.isAcknowledgePressed": false, "PZBService.isOverridePressed": false,
  };
  busy = false;
  enabled = true;

  constructor(readonly program: Program) {}

  private run(fn: string, args: State = {}): State {
    const local: State = { ...args, Counter: 0, Temp_int_Variable: 0 };
    return execute(this.program, fn, this.state, local, 2000, (name, a, val) => {
      const f = name.slice(name.lastIndexOf(".") + 1);
      switch (f) {
        case "IsValid": return val(a[0]);
        case "IsVoiceOutputEnabled":
          local[a[0]] = this.enabled;
          return;
        case "GetIsPlayer": case "IsMTDVoiceOutputEnabled": case "IsPlayerDriven":
          for (const key of a) local[key] = true;
          return;
        case "Map_Find": case "Map_Add_New": {
          const map = val(a[0]), key = String(val(a[1]));
          ensure(map instanceof Map, "Expected sound map");
          if (f === "Map_Find") {
            local[a[2]] = map.get(key) ?? 0;
            return map.has(key);
          }
          const value = val(a[2]);
          ensure(typeof value === "number" || typeof value === "string", "Invalid sound map value");
          map.set(key, value);
          return;
        }
        case "Array_Get": {
          const array = val(a[0]), index = Number(val(a[1]));
          ensure(Array.isArray(array) && index in array, "Invalid cue index");
          local[a[2]] = array[index];
          return;
        }
        case "IsAnyPzbButtonHoldDown":
          local[a[0]] = this.run(f).ButtonsHoldDown;
          return;
        case "TriggerSound":
          this.run(f, { TriggerName: val(a[0]), PlayCount: val(a[1]), DoLoop: val(a[2]), Stop: val(a[3]) });
          return;
        case "Reset":
          this.run(f);
          return;
        case "IsPlaying": return this.busy;
        case "PlaySoundAttached_Component":
          if (a[0] === "SK_Cab_F") this.play.push(String(val(a[3])));
          return 1;
        case "IsComponentTickEnabled": case "SetComponentTickEnabled": case "SetBoolParameter": return true;
        default: throw new Error(`Unsupported voice call ${name} in ${fn}`);
      }
    });
  }

  step(dt = 0.1, busy = false) {
    this.busy = busy;
    this.run("UpdateButtonDuration", { DeltaSeconds: dt });
    this.run("Update", { DeltaTime: dt });
  }

  press(down: boolean, button: string) {
    this.live(down, button);
    this.audio(down, button);
  }

  live(down: boolean, button: string) {
    this.state["PZBService.is" + button + "Pressed"] = down;
  }

  audio(down: boolean, button: string) {
    this.run("OnPZB_" + button, { bActive: down });
  }

  sound(cue: string, count = 1, loop = false, stop = false) {
    this.run("TriggerSound", { TriggerName: cue, PlayCount: count, DoLoop: loop, Stop: stop });
  }

  settle(n = 30) {
    for (let i = 0; i < n; i++) this.step(0.5);
  }

  clear() {
    return this.state.TotalPlayCount === 0 && ![...this.counts.values()].some(Boolean) && !this.state.ZBF_Is_Looping;
  }
}

function overlap(code: Program, button: string, extra: number, busy: boolean, playBefore: number) {
  const m = new Voice(code);
  m.press(true, button);
  for (let i = 0; i < 4; i++) m.step(0.1, busy);
  m.step();
  m.sound("ZBF", extra);
  for (let i = 0; i < playBefore; i++) {
    m.step(1);
    m.step(1);
  }
  m.press(false, button);
  m.settle();
  assert(m.clear(), `Overlap: ${button} ${extra} ${busy} ${playBefore}`);
}

function release(code: Program, button: string, mode: string) {
  const m = new Voice(code);
  m.live(true, button);
  m.settle(1);
  m.audio(true, button);
  for (let i = 0; i < 4; i++) m.step(0.1, true);
  m.settle(8);
  assert(m.play.filter(c => c === "ZBF").length >= 2);
  const prev = m.play.length;
  m.live(false, button);
  // With a lost edge only the live service reports the release.
  if (mode === "late") {
    m.audio(false, button);
    m.audio(true, button);
  } else if (mode === "muted") {
    m.enabled = false;
    m.audio(false, button);
    m.enabled = true;
  } else if (mode === "regular") m.audio(false, button);
  m.settle(20);
  assert(m.clear() && m.play.length - prev <= Number(mode === "late"), `Release: ${button} ${mode}`);
  for (const cue of cues) {
    m.sound(cue);
    m.settle(8);
    assert(m.play.at(-1) === cue && m.clear());
  }
  m.press(true, button);
  m.settle(12);
  m.press(false, button);
  m.settle();
  assert(m.clear());
}

function baseline(code: Program, button: string, duration: number, busy: boolean, cue: string) {
  const m = new Voice(code);
  m.press(true, button);
  for (let i = 0; i < duration; i++) m.step(0.1, busy && i < 5);
  const stopped = m.play.length;
  m.press(false, button);
  m.settle();
  assert(m.clear() && m.play.length >= 1 && m.play.length - stopped <= 1 && m.play.every(c => c === "ZBF"),
    `Baseline: ${button} ${duration} ${busy} ${cue}`);
  if (cue) {
    m.sound(cue);
    m.settle();
    assert(m.play.at(-1) === cue && m.clear());
  }
}

function buttonCases(code: Program, button: string) {
  const short = new Voice(code);
  short.live(true, button);
  short.step();
  short.live(false, button);
  short.step();
  short.audio(true, button);
  short.step();
  short.audio(false, button);
  short.settle();
  assert.deepEqual(short.play, ["ZBF"]);
  assert(short.clear());
  const invalid = new Voice(code);
  invalid.state.PZBService = false;
  invalid.press(true, button);
  invalid.settle();
  assert(invalid.play.length === 1 && invalid.clear());
  const held = new Voice(code);
  held.press(true, button);
  held.settle(32);
  assert(held.play.length > 5);
  held.press(false, button);
  held.settle();
  assert(held.clear());
}

export function replay(_content: string, assets: Assets) {
  const code = functions(lookup(assets, AUDIO), FUNCTIONS);
  let overlaps = 0, releases = 0, sequences = 0;
  for (const button of buttons) {
    for (const extra of [1, 2, 3]) for (const busy of flags) for (let plays = 0; plays < 5; plays++) {
      overlap(code, button, extra, busy, plays);
      overlaps++;
    }
    for (const mode of ["lost", "late", "muted", "regular"]) {
      release(code, button, mode);
      releases++;
    }
    buttonCases(code, button);
    for (const duration of [0, 1, 2, 3, 8, 15, 50, 150]) for (const busy of flags) {
      for (const cue of ["", ...cues]) {
        baseline(code, button, duration, busy, cue);
        sequences++;
      }
    }
  }
  for (const n of [100, 101, 102, 120]) {
    const m = new Voice(code);
    m.counts.set("ZBF", n);
    Object.assign(m.state, { TotalPlayCount: 1, ZBF_Is_Looping: true, LastZBFPlayCount: 101 });
    m.settle();
    assert(m.clear() && !m.play.length);
  }
  for (const cue of ["SIFA", "ZWB"]) {
    const m = new Voice(code);
    m.sound(cue, 0, true);
    m.settle(16);
    assert.deepEqual(m.play, Array(6).fill(cue));
    m.sound(cue, 0, false, true);
    m.settle();
    assert(m.clear());
    assert.deepEqual(m.play, Array(6).fill(cue));
  }
  console.log(`BR145 replay PASS: ${overlaps} overlaps, ${releases} release cases, ${sequences} normal sequences,`,
    "legacy counts, other loops, invalid service, short and held presses");
}
