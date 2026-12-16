# Class 70 / 66 multiple-unit patch

`mu` v3.1 lets the Freightliner Class 70 use the Class 66's UK multiple-unit (MU) signals. The patch overrides only the Class 70 RVM and DriverAI. It preserves the original cab handle labels, local braking, and traction interlocks.

Building the patch requires the TSW 7 base game and `FreightlinerBRClass70`. Run `bun install` once from the repository root, then run the following commands.

```powershell
.\run.ps1 inspect mu
.\run.ps1 check mu --require-receivers
.\run.ps1 build mu
.\run.ps1 verify mu
```

Strict replay also requires `CL-Aggregates` and `EastCoastway`. If either is missing, run `.\run.ps1 check mu` to skip unavailable receivers. Look for `SKIP` in the output.

The build writes `dist/!TSWMod_Class70_Class66_MU.pak`. Before making changes, review the [input fingerprints and release baseline](target.ts), [Blueprint changes](patch.ts), and [offline replay](replay.ts). The [maintenance notes](../../docs/maintenance.md) cover signal mapping and in-game regression tests.
