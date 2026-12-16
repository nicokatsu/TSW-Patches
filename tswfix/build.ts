import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Asset, nameTable } from "./asset";
import { ensure, lookup } from "./binary";
import { CORE, STOCK_PREFIX, registry, seed, type Target } from "./model";
import { MOUNT, REGISTRY, Pak, buildPak, withPak } from "./pak";

export const dlcPath = (content: string, name: string) =>
  join(content, "DLC", `TS2Prototype-WindowsNoEditor-${name}.pak`);
export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export function checkHash(key: string, data: Buffer, expected: string, report = false) {
  const actual = sha256(data);
  if (report) console.log(actual === expected ? "OK" : "CHANGED", actual, key);
  else ensure(actual === expected,
    `Unsupported stock file: ${key}\nexpected ${expected}\nactual   ${actual}\nReview the asset before porting the patch.`);
  return actual === expected;
}

export function sources(content: string, target: Target, report = false) {
  const names = new Map<string, Buffer>(), assets = new Map<string, Asset>();
  let matches = true;
  withPak(join(content, "Paks", CORE), core => {
    for (const [name, digest] of Object.entries(target.core)) {
      const key = "TS2Prototype/Content/Core/" + name + ".uasset";
      const data = core.get(key);
      if (!checkHash(key, data, digest, report)) matches = false;
      if (!report) for (const [k, row] of nameTable(data)) names.set(k, row);
    }
  });
  withPak(dlcPath(content, target.dlc), stock => {
    ensure(stock.mount + STOCK_PREFIX === MOUNT, "DLC mount point changed");
    ensure(!stock.files.has(STOCK_PREFIX + registry(target)), "Stock registry already exists");
    for (const input of target.inputs) {
      const base = STOCK_PREFIX + target.plugin + "/" + input.path;
      const header = stock.get(base + ".uasset"), body = stock.get(base + ".uexp");
      if (!checkHash(base + ".uasset", header, input.header, report)) matches = false;
      if (!checkHash(base + ".uexp", body, input.body, report)) matches = false;
      if (!report) assets.set(input.key, new Asset(header, body));
    }
  });
  ensure(matches, `One or more ${target.mod} inputs changed`);
  return { names, assets };
}

export function build(content: string, target: Target, load = sources) {
  const { names, assets } = load(content, target);
  const files = new Map<string, Buffer>([[registry(target), REGISTRY]]);
  for (const { key, path } of target.inputs) {
    const result = target.patch(key, lookup(assets, key), names);
    const base = target.plugin + "/" + path;
    files.set(base + ".uasset", result.header);
    files.set(base + ".uexp", result.body);
  }
  return buildPak(files, seed(target));
}

export function unpack(data: Buffer, target: Target) {
  const pak = new Pak(data);
  const files = new Map<string, Buffer>([[registry(target), REGISTRY]]);
  const assets = new Map<string, Asset>();
  for (const { key, path } of target.inputs) {
    const base = target.plugin + "/" + path;
    const header = pak.get(base + ".uasset"), body = pak.get(base + ".uexp");
    files.set(base + ".uasset", header);
    files.set(base + ".uexp", body);
    assets.set(key, new Asset(header, body));
  }
  pak.verify(files, seed(target));
  return assets;
}

export function verify(data: Buffer, target: Target) {
  const actual = sha256(data);
  ensure(actual === target.sha256,
    `${target.filename} differs from release\nexpected ${target.sha256}\nactual   ${actual}`);
  return unpack(data, target);
}

// Resolve existing parents, including junctions, before creating any directories.
function canonical(path: string): string {
  const full = resolve(path);
  if (lstatSync(full, { throwIfNoEntry: false })) return realpathSync.native(full);
  ensure(dirname(full) !== full, `Invalid path: ${path}`);
  return join(canonical(dirname(full)), basename(full));
}

function inside(root: string, dir: string) {
  const rel = relative(root, dir);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

function outputDirectory(out: string, content: string) {
  const root = canonical(content);
  const game = /[\\/]WindowsNoEditor[\\/]TS2Prototype[\\/]Content$/i.test(root)
    ? resolve(root, "../../..") : root;
  // DLC and Paks can be junctions to independent locations outside the game.
  const protectedRoots = [game, canonical(join(root, "DLC")), canonical(join(root, "Paks"))];
  function check(dir: string) {
    ensure(!protectedRoots.some(base => inside(base, dir)), "Refusing to write inside game directory");
  }

  const requested = resolve(out);
  check(requested);
  const dir = canonical(requested);
  if (dir !== requested) {
    check(dir);
    // A chain of junctions can enter a protected tree and then leave it again.
    for (let at = dirname(requested); at !== dirname(at); at = dirname(at)) {
      if (lstatSync(at, { throwIfNoEntry: false })) check(realpathSync.native(at));
    }
  }
  return dir;
}

export function writeOutput(out: string, content: string, target: Target, data: Buffer, replace = renameSync) {
  const dir = outputDirectory(out, content);
  ensure(basename(target.filename) === target.filename && target.filename.endsWith(".pak"), "Invalid pak name");
  // Bun can report EEXIST for recursive mkdir on an existing OneDrive folder.
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) mkdirSync(dir, { recursive: true });
  const path = join(dir, target.filename);
  const old = lstatSync(path, { throwIfNoEntry: false });
  ensure(!old?.isSymbolicLink(), `Refusing to replace a symlink: ${path}`);
  if (old && readFileSync(path).equals(data)) return path;

  const temp = join(dir, randomUUID() + ".tmp");
  const fd = openSync(temp, "wx");
  try {
    try {
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
    ensure(readFileSync(temp).equals(data), "Output readback mismatch");
    replace(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
  return path;
}
