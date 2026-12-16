import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BR145 } from "../mods/br145/target";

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
      const bad = invoke("check", "br145", "--require-receivers");
      expect(bad.status).toBe(2);
      expect(bad.stderr).toContain("MU replay/check only");
      writeFileSync(join(cwd, BR145.filename), "invalid");
      const mismatch = invoke("verify", "br145", "--out", cwd);
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain(BR145.filename + " differs from release");
    } finally {
      rmSync(cwd, { recursive: true });
    }
  }, 30000);
}
