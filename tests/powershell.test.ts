import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BR145 } from "../mods/br145/target";
import { CORE } from "../tswfix/model";

const script = join(import.meta.dir, "..", "run.ps1");
for (const shell of ["powershell.exe", "pwsh.exe"]) {
  test.skipIf(!Bun.which(shell))(`${shell} forwards arguments, locates CLI and returns exit codes`, () => {
    const cwd = mkdtempSync(join(tmpdir(), "tsw ps args "));
    try {
      const invoke = (...args: string[]) => spawnSync(shell, [
        "-NoProfile", "-NonInteractive", "-File", script, ...args,
      ], { cwd, encoding: "utf8", env: { ...process.env, TSW_CONTENT: join(cwd, "missing") } });
      const help = invoke("--help");
      expect(help.status).toBe(0);
      expect(help.stdout).toContain("--require-receivers");
      expect(help.stdout).toContain("run.ps1 install");
      const bad = invoke("check", "br145", "--require-receivers");
      expect(bad.status).toBe(2);
      expect(bad.stderr).toContain("MU replay/check only");
      writeFileSync(join(cwd, BR145.filename), "invalid");
      const mismatch = invoke("verify", "br145", "--out", cwd);
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain(BR145.filename + " differs from release");
      mkdirSync(join(cwd, "Paks"));
      writeFileSync(join(cwd, "Paks", CORE), "fixture");
      const install = invoke("install", "br145", "--content", cwd, "--out", cwd, "--documents", cwd);
      expect(install.status).toBe(1);
      expect(install.stderr).toContain(BR145.filename + " differs from release");
      const invalid = invoke("install", "mu", "--documents", join(cwd, "missing"));
      expect(invalid.status).toBe(2);
      expect(invalid.stderr).toContain("Cannot locate Documents");
      expect(existsSync(join(cwd, "My Games"))).toBe(false);
    } finally {
      rmSync(cwd, { recursive: true });
    }
  }, 30000);
}
