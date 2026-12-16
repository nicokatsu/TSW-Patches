import { AssertionError } from "node:assert";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import { build, sha256, sources, unpack, verify, writeOutput } from "./build";
import { CORE, type Target } from "./model";
import { targets } from "./targets";

export function contentRoot(given?: string) {
  const suffix = "WindowsNoEditor/TS2Prototype/Content";
  const choices: string[] = [];
  if (given) {
    const root = given.replace(/^~(?=$|[\\/])/, () => homedir());
    choices.push(root, join(root, suffix));
  } else if (process.platform === "win32") {
    for (const drive of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
      for (const library of ["SteamLibrary", "Program Files (x86)/Steam"]) {
        choices.push(join(drive + ":/", library, "steamapps/common/Train Sim World 7", suffix));
      }
    }
  }
  for (const dir of choices) {
    if (statSync(join(dir, "Paks", CORE), { throwIfNoEntry: false })?.isFile()) {
      return realpathSync.native(dir);
    }
  }
  throw new Error("Set TSW_CONTENT or supply --content pointing to TSW7 or TS2Prototype/Content");
}

export class UsageError extends Error {}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv, allowPositionals: true,
      options: {
        content: { type: "string" },
        out: { type: "string" },
        documents: { type: "string" },
        "require-receivers": { type: "boolean", default: false },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

const actions = ["inspect", "build", "verify", "replay", "check", "install"];
const tools = { contentRoot, build, unpack, targets: targets as readonly Target[], log: console.log };

function userContent(documents?: string) {
  if (!documents || !isAbsolute(documents) || !statSync(documents, { throwIfNoEntry: false })?.isDirectory()) {
    throw new UsageError("Cannot locate Documents. Use .\\run.ps1 install or supply --documents PATH.");
  }
  return join(documents, "My Games", "TrainSimWorld7", "Saved", "UserContent");
}

export function run(argv: string[], deps = tools) {
  const { values, positionals } = parse(argv);
  const [action, name = "all"] = positionals;
  const selected = deps.targets.filter(t => name === "all" || name === t.mod);
  const names = ["all", ...deps.targets.map(t => t.mod)];
  const usage = `Usage: bun run tswfix/cli.ts <${actions.join("|")}> [${names.join("|")}]` +
    " [--content PATH] [--out PATH] [--require-receivers]\n" +
    `Install: .\\run.ps1 install [${names.join("|")}] [--documents PATH] [--out SOURCE]\n` +
    "PowerShell detects Documents automatically. Direct Bun usage requires --documents PATH.";
  if (values.help) {
    deps.log(usage);
    return;
  }
  if (positionals.length > 2 || !actions.includes(action) || !selected.length) throw new UsageError(usage);
  const replay = action === "replay" || action === "check";
  const strict = values["require-receivers"];
  if (strict && (!replay || !selected.some(t => t.supportsReceivers))) {
    throw new UsageError("--require-receivers is for MU replay/check only");
  }
  const installing = action === "install";
  if (!installing && values.documents !== undefined) throw new UsageError("--documents is for install only");
  const out = values.out ?? "dist";
  const destination = installing ? userContent(values.documents) : out;
  const content = action === "verify" ? "" : deps.contentRoot(values.content ?? process.env.TSW_CONTENT);
  if (content) deps.log("Content:", content);
  const pending = new Map<Target, Buffer>();
  for (const target of selected) {
    if (action === "inspect") {
      sources(content, target, true);
      continue;
    }
    const source = join(out, target.filename);
    // A fresh checkout has no dist/. Never silently replace an invalid release.
    const fromDisk = action === "verify" || (installing &&
      (values.out !== undefined || lstatSync(source, { throwIfNoEntry: false }) !== undefined));
    if (installing) deps.log(fromDisk ? "Reading" : "Building", fromDisk ? source : target.mod);
    const data = fromDisk ? readFileSync(source) : deps.build(content, target);
    const assets = action === "verify" || action === "check" || installing ? verify(data, target) : undefined;
    if (replay) target.replay(content, assets ?? deps.unpack(data, target), strict && !!target.supportsReceivers);
    const digest = sha256(data);
    deps.log(target.filename, data.length, digest, digest === target.sha256 ? "release match" : "development build");
    if (action === "build" || installing) pending.set(target, data);
  }
  // A failed transform must not leave a partially built set on disk.
  for (const [target, data] of pending) {
    const path = writeOutput(destination, content, target, data);
    if (installing) verify(readFileSync(path), target);
    deps.log(installing ? "Installed" : "Wrote", path);
  }
}

if (import.meta.main) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    const detail = error instanceof AssertionError ? error.stack : error instanceof Error ? error.message : String(error);
    console.error("Build tools:", detail);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
