# TSW-Patches

This repository contains two patches for Train Sim World 7. Both patches use TypeScript and Bun. You can build each one independently from your local copy of the base game and the corresponding original DLC.

| Target | Baseline | Output | Components modified |
| --- | --- | --- | --- |
| [`mu`](mods/mu/README.md) | 3.1 | `!TSWMod_Class70_Class66_MU.pak` | Freightliner Class 70 RVM and DriverAI |
| [`br145`](mods/br145/README.md) | 3 | `!TSWMod_BR145Expert_ZBF.pak` | BR 145 Expert BSAAS voice component |

## Quick start on Windows

Open Windows PowerShell 5.1 or PowerShell 7 in the repository root. Install [Bun](https://bun.sh/) and make sure `bun` is on your `PATH`. Run `bun install` once to install the dependencies. The tools were tested with Bun 1.4.0-canary.1 on Windows.

The script runs from the repository root and restores your working directory when it exits.

```powershell
bun install
bun run typecheck
.\run.ps1 test
.\run.ps1 inspect all
.\run.ps1 replay all
.\run.ps1 check all --require-receivers
.\run.ps1 build all
.\run.ps1 verify all
```

To work on a single patch, replace `all` with `mu` or `br145`. Omit `--require-receivers` when checking `br145`. The script searches common Steam library locations for TSW 7. If it cannot find the game, set `TSW_CONTENT` to the game root or the full path to `WindowsNoEditor\TS2Prototype\Content`.

```powershell
$env:TSW_CONTENT = '<game root or Content directory>'
.\run.ps1 inspect mu
.\run.ps1 build mu
```

Builds go to `dist/`. Filenames stay the same across releases. Each module records its version in `target.ts`. The source distribution excludes game files, older patches, saved games, and prebuilt pak files.

## Installing patches for TSW 7

Run `bun install` once to install the dependencies. Then choose one of the following commands.

```powershell
.\run.ps1 install mu      # Class 70 / 66 only
.\run.ps1 install br145   # BR 145 Expert only
.\run.ps1 install all     # Both patches, also available as .\run.ps1 install
```

The script locates your Windows Documents folder, including folders redirected to OneDrive. It creates `My Games\TrainSimWorld7\Saved\UserContent` under Documents if needed and installs the patches there. Only `install` writes patches to this folder. The script never starts the game or changes saved games.

By default, the installer reads the selected packages from `dist/`. If a package is missing, it builds it in memory from the original DLC. All selected packages must pass release verification before the installer writes any files. It then replaces each matching file atomically and reads it back to verify it. If a file is locked, earlier replacements stay in place. Release the lock and run the command again.

The installer skips identical files and leaves unrelated files alone. Move any older packages with version numbers in their filenames out of the installation folder to avoid loading the same patch twice.

The installer needs to locate the game directory to protect the original files. Two options control where it reads and writes packages.

- `--out PATH` sets the **source directory** for existing packages. A missing package causes the command to fail.
- `--documents PATH` specifies the absolute path to an existing Documents folder. The installer appends the subdirectory shown above. This option is required when running `install` directly with Bun.

## Commands

| Command | Purpose | Requires game files |
| --- | --- | --- |
| `test` | Test target selection, pak reading and writing, corruption detection, branch relocation, and input and output safeguards using synthetic data. | No |
| `inspect` | Print SHA-256 hashes for the required original entries and exit on a mismatch without modifying any assets. | Yes |
| `build` | Build from original assets, check package contents, indexes, export tables, and jumps, then write the packages to `dist/`. | Yes |
| `install` | Verify and install the selected patches in `UserContent` under Documents. | Yes |
| `verify` | Check existing pak files on disk against the release baselines. | No |
| `replay` | Rebuild in memory, decode the generated pak files, and replay their behavior during development. | Yes |
| `check` | Rebuild in memory, require a match with the release hashes, and replay the patched behavior. | Yes |

`check` ignores any files already in `dist/`. To verify release packages in a specific directory, run `.\run.ps1 verify all --out 'path to folder'`. With `build`, `--out` sets the output directory. The build replaces existing files with matching names.

Both `build` and `install` refuse to write to the game directory. If `Content/DLC` or `Content/Paks` points to external storage through a directory junction, the same protection covers the junction target and all its subdirectories.

You can also run Bun directly from the repository root. `bun test` uses synthetic data. On Windows it also tests argument forwarding and exit codes with each available version of PowerShell. Run `bun run typecheck` to check types.

```sh
bun test
bun run tswfix/cli.ts inspect all
bun run tswfix/cli.ts replay all
bun run tswfix/cli.ts check all --require-receivers
bun run tswfix/cli.ts build all
bun run tswfix/cli.ts verify all
```

## Required files and compatibility

Every build reads `Paks/TS2Prototype-WindowsNoEditor.pak` from the base game. Each DLC name below corresponds to `DLC/TS2Prototype-WindowsNoEditor-<name>.pak`.

- `mu` requires only `FreightlinerBRClass70` to build. To run a Class 70 with a Class 66 in the game, you also need the corresponding Class 66 DLC.
- `br145` requires only `BR145Expert` to build.
- Paired `mu` replays use `CL-Aggregates` and `EastCoastway`. The replay prints `SKIP` for each missing receiver. Use `--require-receivers` to make a missing receiver fail the check.
- Testing covers the PC version of TSW 7. The build tools check original asset hashes to prevent old Blueprint offsets from being applied to updated files. The generated patches do not check the game version at runtime. Other versions remain untested.

**What offline replay covers**

Offline replay simulates selected native functions to check signal values and voice queues. Actual tractive effort, game load order, and audio across liveries still need in-game testing.

## Repository layout

- [mods/](mods/) contains a directory for each patch. `target.ts` stores the version, input fingerprints, and output hash. `patch.ts` modifies the Blueprints, and `replay.ts` checks the resulting behavior.
- [tswfix/](tswfix/) handles the command line, reads original files, parses Blueprints, builds packages, and verifies them. The [target registry](tswfix/targets.ts) determines the order in which `all` runs the patches.
- [tests/](tests/) contains unit tests that run without the game. The [maintenance notes](docs/maintenance.md) cover adding patches, adapting to game updates, and manual regression tests. See [AGENTS.md](AGENTS.md) for repository conventions.
