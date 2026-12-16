import { describe, expect, test } from "bun:test";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { BR145 } from "../mods/br145/target";
import { MU } from "../mods/mu/target";
import { bytes, Cursor, encode, i32, join, memory, safeNumber } from "../tswfix/binary";
import { checkHash, sha256, verify, writeOutput } from "../tswfix/build";
import { buildPak, MOUNT, Pak, pathHash, REGISTRY } from "../tswfix/pak";
import { Code, decode } from "../tswfix/vm";

describe("deterministic pak", () => {
  const files = new Map([
    ["Sample/AssetRegistry.bin", REGISTRY],
    ["Sample/Content/Small.uasset", Buffer.from("abc".repeat(2700))],
    ["Sample/Content/Large.uexp", Buffer.from(Array.from({ length: 256 * 513 }, (_, i) => i & 255))],
  ]);
  const data = buildPak(files, 123);

  test("matches the pre-migration synthetic package byte for byte", () => {
    expect(data.length).toBe(6272);
    expect(sha256(data)).toBe("9fc78d1ac658f4004d3d588201f4ba51e62abf3f5fca16017c79cd238d230e9a");
    expect(pathHash("Sample/Content/Large.uexp", 123)).toBe(0x3f1c29f39e719f44n);
  });

  test("round trip and order including 64 KiB chunks", () => {
    expect(buildPak(files, 123).equals(data)).toBe(true);
    const pak = new Pak(data);
    expect(pak.mount).toBe(MOUNT);
    expect([...pak.files.keys()]).toEqual([...files.keys()]);
    pak.verify(files, 123);
    for (const [name, expected] of files) {
      expect(pak.get(name).equals(expected)).toBe(true);
      expect(pathHash(name, 123)).toBe(pathHash(name.toUpperCase(), 123));
    }
  });

  test("detects corrupt payload", () => {
    const bad = Buffer.from(data);
    bad[73] ^= 1;
    expect(() => new Pak(bad).verify(files, 123)).toThrow("payload checksum");
  });

  test("detects corrupt index", () => {
    const bad = Buffer.from(data);
    bad[Number(data.readBigUInt64LE(data.length - 221 + 25))] ^= 1;
    expect(() => new Pak(bad)).toThrow("index checksum");
  });

  test("reads a v10 index past 4 GiB without loading the intervening data", () => {
    const image = Buffer.from(data);
    const footer = image.length - 221;
    const index = Number(image.readBigUInt64LE(footer + 25));
    const gap = 2 ** 32;
    image.writeUInt32LE(10, footer + 21);
    image.writeBigUInt64LE(BigInt(gap + index), footer + 25);
    const source = memory(image);
    // Move only the primary index and footer. Secondary indexes and entries
    // remain at their original absolute addresses.
    const pak = new Pak({
      length: image.length + gap,
      readAt(at, size) {
        if (at < gap + index && at + size > footer) throw new Error("Read into the gap");
        return source.readAt(at >= gap ? at - gap : at, size);
      },
    });
    expect(pak.version).toBe(10);
    for (const [key, expected] of files) expect(pak.get(key).equals(expected)).toBe(true);
    expect(() => pak.verify(files, 123)).toThrow("format");
  });

  test("rejects wrong allowlist or seed", () => {
    const pak = new Pak(data);
    expect(() => pak.verify(new Map(), 123)).toThrow("pak entries");
    expect(() => pak.verify(files, 321)).toThrow("seed");
  });

  test("rejects invalid paths", () => {
    for (const name of ["../bad", "/abs", "plugin/../asset", "plugin\\asset", "x//y"]) {
      expect(() => buildPak(new Map([[name, REGISTRY]]), 123)).toThrow("Bad path");
    }
  });
});

describe("VM and binary fields", () => {
  function fixture(code: Buffer, length = code.length) {
    return {
      names: ["Demo"], objects: new Map<number, string>(), exports: new Map([[1, "Demo"]]),
      raw: new Map<number, Buffer>([[1, join(i32(length, code.length), code, Buffer.alloc(12))]]),
    };
  }

  test("branch relocation", () => {
    const asset = fixture(join(bytes(6), i32(5), bytes(4, 11, 0x53)));
    const c = new Code(asset, 1);
    c.copy(0);
    c.add(bytes(11));
    c.copy(5);
    c.copy(7);
    asset.raw.set(1, c.finish());
    const ops = decode(asset, 1);
    expect(ops.get(0)).toMatchObject({ text: "goto 6", next: 5 });
    expect(ops.get(6)).toMatchObject({ text: "return ", next: 8 });
  });

  test("rejects jumps into operands", () => {
    const asset = fixture(join(bytes(6), i32(2), bytes(4, 11, 0x53)));
    expect(() => decode(asset, 1)).toThrow("Invalid target");
  });

  test("FName serialized width differs from VM width", () => {
    const asset = fixture(join(bytes(0x21), i32(0, 0), bytes(0x53)), 14);
    const ops = decode(asset, 1);
    expect(ops.get(0)).toMatchObject({ text: "'Demo'", next: 13 });
    expect(ops.get(13)?.text).toBe("end");
  });

  test("name records and 64-bit offsets", () => {
    expect(encode("abc")).toEqual(join(i32(4), Buffer.from("abc\0")));
    const wide = join(i32(-3), Buffer.from("测试\0", "utf16le"));
    expect(new Cursor(memory(wide)).string()).toBe("测试");
    expect(safeNumber(3695479169n)).toBe(3695479169);
    expect(() => safeNumber(2n ** 53n)).toThrow("Out of range");
  });
});

describe("input and output guards", () => {
  const linkType = process.platform === "win32" ? "junction" : "dir";

  test("rejects unknown stock inputs and releases", () => {
    const data = Buffer.from("unknown");
    expect(() => checkHash("sample", data, "0".repeat(64))).toThrow("Unsupported stock file");
    for (const target of [MU, BR145]) expect(() => verify(data, target)).toThrow("differs from release");
  });

  test("guards the game tree, replaces atomically, cleans up failed writes", () => {
    const root = mkdtempSync(path(tmpdir(), "tsw-output-"));
    try {
      const game = path(root, "game", "WindowsNoEditor", "TS2Prototype", "Content");
      const out = path(root, "dist");
      const old = Buffer.from("old"), data = Buffer.from("new");
      for (const dir of [game, path(game, "DLC"), path(root, "game")]) {
        expect(() => writeOutput(dir, game, MU, data)).toThrow("inside game");
      }
      expect(existsSync(game)).toBe(false);
      const target = writeOutput(out, game, MU, old);
      const fail = () => { throw new Error("locked"); };
      expect(writeOutput(out, game, MU, old, fail)).toBe(target);
      expect(() => writeOutput(out, game, MU, data, fail)).toThrow("locked");
      expect(readFileSync(target)).toEqual(old);
      expect(readdirSync(out)).toEqual([MU.filename]);
      writeOutput(out, game, MU, data);
      expect(readFileSync(target)).toEqual(data);
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  test("rejects an output parent linked to the game directory", () => {
    const root = mkdtempSync(path(tmpdir(), "tsw-link-"));
    try {
      const game = mkdtempSync(path(root, "game-"));
      const link = path(root, "link");
      symlinkSync(game, link, linkType);
      expect(() => writeOutput(path(link, "DLC"), game, MU, REGISTRY)).toThrow("inside game");
      expect(readdirSync(game)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  for (const folder of ["DLC", "Paks"]) {
    test(`protects external ${folder} through its junction, real path and another alias`, () => {
      const root = mkdtempSync(path(tmpdir(), "tsw-external-"));
      try {
        const content = path(root, "game", "WindowsNoEditor", "TS2Prototype", "Content");
        const linked = path(content, folder);
        const external = path(root, folder);
        const alias = path(root, "alias");
        mkdirSync(content, { recursive: true });
        mkdirSync(external);
        symlinkSync(external, linked, linkType);
        symlinkSync(external, alias, linkType);
        const existing = path(external, MU.filename);
        writeFileSync(existing, "original");

        for (const out of [linked, external, alias]) {
          expect(() => writeOutput(out, content, MU, REGISTRY)).toThrow("inside game");
          expect(() => writeOutput(path(out, "new", "mods"), content, MU, REGISTRY)).toThrow("inside game");
        }
        expect(readFileSync(existing, "utf8")).toBe("original");
        expect(readdirSync(external)).toEqual([MU.filename]);

        const sibling = path(root, folder + "-output");
        const safeLink = path(root, "output-link");
        mkdirSync(sibling);
        symlinkSync(sibling, safeLink, linkType);
        writeOutput(path(safeLink, "dist"), content, MU, REGISTRY);
        expect(readFileSync(path(sibling, "dist", MU.filename))).toEqual(REGISTRY);
      } finally {
        rmSync(root, { recursive: true });
      }
    });
  }

  test("rejects a path under DLC even when a nested junction points outside it", () => {
    const root = mkdtempSync(path(tmpdir(), "tsw-nested-"));
    try {
      const content = path(root, "Content");
      const dlc = path(content, "DLC");
      const external = mkdtempSync(path(root, "external-"));
      const nested = mkdtempSync(path(root, "nested-"));
      const alias = path(root, "alias");
      mkdirSync(content);
      symlinkSync(external, dlc, linkType);
      symlinkSync(external, alias, linkType);
      symlinkSync(nested, path(external, "mods"), linkType);
      for (const dir of [dlc, external, alias]) {
        expect(() => writeOutput(path(dir, "mods", "new"), content, BR145, REGISTRY)).toThrow("inside game");
      }
      expect(readdirSync(nested)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});
