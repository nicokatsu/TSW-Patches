import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { BR145 } from "../mods/br145/target";
import { MU } from "../mods/mu/target";
import { Asset } from "../tswfix/asset";
import { encode, i32, join as concat } from "../tswfix/binary";
import { build, sha256 } from "../tswfix/build";
import { contentRoot, run, UsageError } from "../tswfix/cli";
import { CORE, registry, seed, type Target } from "../tswfix/model";
import { Pak } from "../tswfix/pak";
import { targets } from "../tswfix/targets";

function temporary(fn: (root: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "tsw-cli-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true });
  }
}

// One synthetic name, one export, no imports or game bytes.
function fixture() {
  const row = concat(encode("Sample"), i32(0));
  const names = 193, exports = names + row.length;
  const header = Buffer.alloc(exports + 104);
  const body = Buffer.alloc(516, 65);
  i32(1, names, 0, 0, 1, exports, 0, exports, header.length).copy(header, 41);
  row.copy(header, names);
  header.writeInt32LE(header.length, names - 169);
  header.writeInt32LE(1, names - 76);
  header.writeBigInt64LE(BigInt(header.length + 512), names - 24);
  header.writeBigInt64LE(512n, exports + 28);
  header.writeBigInt64LE(BigInt(header.length), exports + 36);
  return new Asset(header, body);
}

test("target registration, unique paths and release metadata", () => {
  expect(targets).toEqual([MU, BR145]);
  expect(targets.map(t => t.mod)).toEqual(["mu", "br145"]);
  const filenames = new Set<string>();
  for (const t of targets) {
    expect(t.mod).not.toBe("all");
    expect(filenames.has(t.filename.toLowerCase())).toBe(false);
    filenames.add(t.filename.toLowerCase());
    expect(t.filename).toBe(basename(t.filename));
    expect(t.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(new Set(t.inputs.map(i => i.key)).size).toBe(t.inputs.length);
    expect(new Set(t.inputs.map(i => i.path)).size).toBe(t.inputs.length);
    for (const input of t.inputs) {
      expect(input.header).toMatch(/^[a-f0-9]{64}$/);
      expect(input.body).toMatch(/^[a-f0-9]{64}$/);
    }
  }
});

test("stable filenames and original index seeds", () => {
  expect(MU.filename).toBe("!TSWMod_Class70_Class66_MU.pak");
  expect(BR145.filename).toBe("!TSWMod_BR145Expert_ZBF.pak");
  expect(seed(MU)).toBe(3414684502);
  expect(seed(BR145)).toBe(2288113241);
});

test("rebuild preserves the original asset and checks export changes", () => {
  const a = fixture();
  const changes = new Map([[1, Buffer.alloc(256, 66)]]);
  const b = a.rebuild(a.names, new Map(), changes);
  expect(b.piece(1).length).toBe(256);
  expect(a.piece(1).length).toBe(512);
  expect(b.exports).toEqual(a.exports);
  expect(() => a.rebuild(a.names, new Map(), new Map([[1, a.piece(1)]]))).toThrow("changed exports");
});

test("build calls each patch in order and puts registry first", () => {
  const calls: string[] = [];
  const assets = new Map(MU.inputs.map(i => [i.key, fixture()]));
  const names = new Map([["demo", Buffer.from("name")]]);
  const target: Target = {
    ...MU, mod: "sample",
    patch(key, asset, core) {
      expect(core).toBe(names);
      expect(assets.get(key)).toBe(asset);
      calls.push(key);
      return asset;
    },
  };
  const pak = new Pak(build("Content", target, () => ({ assets, names })));
  expect(calls).toEqual(target.inputs.map(i => i.key));
  const entries = target.inputs.flatMap(i => [".uasset", ".uexp"].map(ext => target.plugin + "/" + i.path + ext));
  expect([...pak.files.keys()]).toEqual([registry(target), ...entries]);
});

function fakeTools(root: string) {
  return {
    log: () => {},
    contentRoot: () => join(root, "Content"),
    build: (_content: string, target: Target) => Buffer.from(target.mod),
    unpack: () => new Map<string, Asset>(),
    targets,
  };
}

test("single builds only write the requested file", () => {
  for (const t of targets) temporary(root => {
    const out = join(root, "out");
    run(["build", t.mod, "--out", out], fakeTools(root));
    expect(readdirSync(out)).toEqual([t.filename]);
    expect(readFileSync(join(out, t.filename), "utf8")).toBe(t.mod);
  });
});

test("build all defers writes until every transform succeeds", () => {
  temporary(root => {
    const out = join(root, "out");
    const deps = fakeTools(root);
    deps.build = (_, target) => {
      if (target === BR145) throw new Error("second transform failed");
      return Buffer.from(target.mod);
    };
    expect(() => run(["build", "--out", out], deps)).toThrow("second transform failed");
    expect(existsSync(out)).toBe(false);
  });
});

// Use real package checks with synthetic assets. No test installs into the user's Documents.
function installation(root: string) {
  const docs = join(root, "OneDrive", "我的 文档");
  const dest = join(docs, "My Games", "TrainSimWorld7", "Saved", "UserContent");
  const source = join(root, "packages");
  mkdirSync(docs, { recursive: true });
  mkdirSync(source);
  const releases = targets.map(t => {
    const target = { ...t, patch: (_key: string, asset: Asset) => asset };
    const data = build("", target, () => ({
      names: new Map(), assets: new Map(t.inputs.map(i => [i.key, fixture()])),
    }));
    writeFileSync(join(source, t.filename), data);
    return { ...target, sha256: sha256(data) };
  });
  const deps = {
    ...fakeTools(root), targets: releases,
    build: () => { throw new Error("unexpected build"); },
  };
  const install = (...args: string[]) => run(["install", ...args, "--documents", docs, "--out", source], deps);
  return { docs, dest, source, deps, install };
}

test("install selects only the requested package and skips identical files", () => {
  for (const t of targets) temporary(root => {
    const { source, dest, install } = installation(root);
    const other = t === MU ? BR145 : MU;
    rmSync(join(source, other.filename));
    mkdirSync(dest, { recursive: true });
    const file = join(dest, t.filename);
    writeFileSync(file, "old");
    writeFileSync(join(dest, other.filename), "untouched");
    writeFileSync(join(dest, "unrelated.pak"), "unrelated");
    install(t.mod);
    expect(readFileSync(file)).toEqual(readFileSync(join(source, t.filename)));
    expect(readFileSync(join(dest, other.filename), "utf8")).toBe("untouched");
    expect(readFileSync(join(dest, "unrelated.pak"), "utf8")).toBe("unrelated");
    utimesSync(file, 1000000000, 1000000000);
    const before = statSync(file).mtimeMs;
    install(t.mod);
    expect(statSync(file).mtimeMs).toBe(before);
  });
});

test("install and install all create UserContent and copy only registered packages", () => {
  for (const args of [[], ["all"]]) temporary(root => {
    const { source, dest, install } = installation(root);
    writeFileSync(join(source, "unrelated.pak"), "not selected");
    install(...args);
    expect(readdirSync(dest).sort()).toEqual(targets.map(t => t.filename).sort());
    for (const t of targets) {
      expect(readFileSync(join(dest, t.filename))).toEqual(readFileSync(join(source, t.filename)));
    }
  });
});

test("install avoids recreating existing UserContent folders on OneDrive", () => {
  temporary(root => {
    const { install } = installation(root);
    const mkdir = spyOn(fs, "mkdirSync");
    try {
      install("mu");
      expect(mkdir).toHaveBeenCalledTimes(1);
      install("br145");
      expect(mkdir).toHaveBeenCalledTimes(1);
    } finally {
      mkdir.mockRestore();
    }
  });
});

test("install builds missing default packages in memory and verifies them before writing", () => {
  temporary(root => {
    const { docs, source, dest, deps } = installation(root);
    const calls: string[] = [];
    const original = process.cwd();
    try {
      process.chdir(root);
      mkdirSync("dist");
      writeFileSync(join("dist", MU.filename), readFileSync(join(source, MU.filename)));
      const args = ["install", "--documents", docs];
      expect(() => run(args, { ...deps, build: () => Buffer.from("bad") })).toThrow("differs from release");
      expect(existsSync(dest)).toBe(false);
      run(args, { ...deps, build: (_, t) => {
        calls.push(t.mod);
        return readFileSync(join(source, t.filename));
      } });
      expect(calls).toEqual([BR145.mod]);
      expect(readdirSync("dist")).toEqual([MU.filename]);
      expect(readdirSync(dest).sort()).toEqual(targets.map(t => t.filename).sort());
    } finally {
      process.chdir(original);
    }
  });
});

test("install all verifies every source before changing the destination", () => {
  temporary(root => {
    const { source, dest, install } = installation(root);
    mkdirSync(dest, { recursive: true });
    const original = join(dest, MU.filename);
    writeFileSync(original, "preserve");
    writeFileSync(join(source, BR145.filename), "corrupt");
    expect(() => install("all")).toThrow("differs from release");
    rmSync(join(source, BR145.filename));
    expect(() => install("all")).toThrow();
    expect(readdirSync(dest)).toEqual([MU.filename]);
    expect(readFileSync(original, "utf8")).toBe("preserve");
  });
});

test("install requires Documents and refuses a UserContent junction into game DLC", () => {
  temporary(root => {
    const { dest, deps, install } = installation(root);
    expect(() => run(["install", "mu"], deps)).toThrow(UsageError);
    expect(() => run(["install", "mu", "--documents", "."], deps)).toThrow(UsageError);
    expect(() => run(["build", "mu", "--out", root, "--documents", root], deps)).toThrow(UsageError);
    expect(() => install("unknown")).toThrow(UsageError);
    expect(() => install("all", "--require-receivers")).toThrow(UsageError);
    const dlc = join(deps.contentRoot(), "DLC");
    mkdirSync(dlc, { recursive: true });
    mkdirSync(join(dest, ".."), { recursive: true });
    symlinkSync(dlc, dest, process.platform === "win32" ? "junction" : "dir");
    expect(() => install("mu")).toThrow("inside game");
    expect(readdirSync(dlc)).toEqual([]);
  });
});

test("all only requests strict receiver checks for MU", () => {
  const calls: [string, boolean][] = [];
  const list = targets.map(t => ({
    ...t, replay(_content: string, _assets: unknown, strict: boolean) { calls.push([t.mod, strict]); },
  }));
  run(["replay", "all", "--require-receivers"], { ...fakeTools("."), targets: list });
  expect(calls).toEqual([["mu", true], ["br145", false]]);
});

test("rejects invalid receiver flags before discovering game files", () => {
  for (const pair of [["build", "mu"], ["check", "br145"], ["verify", "all"]]) {
    const deps = { ...fakeTools("."), contentRoot: () => { throw new Error("unexpected discovery"); } };
    expect(() => run([...pair, "--require-receivers"], deps)).toThrow(UsageError);
  }
});

test("accepts both a game root and its Content directory", () => {
  temporary(root => {
    const content = join(root, "WindowsNoEditor", "TS2Prototype", "Content");
    mkdirSync(join(content, "Paks"), { recursive: true });
    writeFileSync(join(content, "Paks", CORE), "");
    expect(contentRoot(root)).toBe(contentRoot(content));
  });
});
