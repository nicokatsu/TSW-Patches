# Class 70 / 66 multiple-unit patch

`mu` v3.1 lets the Freightliner Class 70 use the Class 66's UK multiple-unit (MU) signals. The patch overrides only the Class 70 RVM and DriverAI. It preserves the original cab handle labels, local braking, and traction interlocks.

Building the patch requires the TSW 7 base game and `FreightlinerBRClass70`. Run the following commands from the repository root.

```powershell
.\run.cmd inspect mu
.\run.cmd check mu --require-receivers
.\run.cmd build mu
.\run.cmd verify mu
```

Strict replay also requires `CL-Aggregates` and `EastCoastway`. If either is missing, run `.\run.cmd check mu` to skip unavailable receivers. Look for `SKIP` in the output.

The build writes `dist/!TSWMod_Class70_Class66_MUv3_1.pak`. Before making changes, review the [input fingerprints and release baseline](target.py), [Blueprint changes](patch.py), and [offline replay](replay.py). The [maintenance notes](../../docs/maintenance.md) cover signal mapping and in-game regression tests.
