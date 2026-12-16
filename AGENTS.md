# Maintenance guidelines for Codex

Work from the repository root. All TSW 7 patches share the TypeScript, Bun, and PowerShell toolchain. Preserve current release behavior by default. When the user requests a change to one patch, limit the changes to that module and its tests. See [README.md](README.md) for commands and [docs/maintenance.md](docs/maintenance.md) for offsets, known issues, and regression tests.

## Getting started

1. Run `bun install` once to install the locked dependencies. Start with `bun run typecheck` and `.\run.ps1 test`. If the DLCs are available locally, run `.\run.ps1 inspect all` and `.\run.ps1 check all --require-receivers`. If you have access to only one DLC, select the corresponding target and report which checks you could not run.
2. Look up the version, paths, input fingerprints, and release hash in `mods/<target>/target.ts`. The same directory contains the patch logic in `patch.ts` and offline replay in `replay.ts`. Test all targets after changing shared code.
3. Each patch must build independently of older pak files, intermediate JSON, personal saves, temporary work directories, and other patches. Treat the game directory as read-only and keep build output in `dist/`. Keep game assets, personal files, caches, and build artifacts out of source control. The user decides separately whether to install, upload, or publish a patch. When the user requests installation, run `.\run.ps1 install <target>` to install into `UserContent` under Documents. For installation tests, point `--documents` at a temporary directory.
4. When developing a new version, run `.\run.ps1 replay mu` or `.\run.ps1 replay br145` before building. Confirm that the changes are intentional before updating the version, release hash, and maintenance notes. Keep output filenames fixed and free of version numbers. Keep the index seed unchanged across releases. Refactoring must pass the existing `check` and preserve byte-for-byte output.
5. Without the game, run `bun test`. Report the commands you ran, skipped tests, and any behavior that still needs in-game verification. Never describe an offline replay as an in-game test.

## Adding a patch

Follow the [maintenance notes](docs/maintenance.md) to create an independent module. Implement the `Target` interface defined in `tswfix/model.ts` and register the target in `tswfix/targets.ts`. Document the module and add tests that use no game assets. Reuse the existing packaging and verification tools. Keep locomotive-specific logic out of the shared builder and command line.

## Limits on changes

- **Class 70 / 66** — Override only the Class 70. Preserve the original Power Handle labels and localization keys in both cabs. Keep debug labels out of releases. Retain local control, the traction lock, PCS, generator field, and other interlocks. Never force the trailing locomotive to apply power.
- **BR 145** — Change only the voice component. Use the PZB service only to read button states. Preserve one-off announcements, repeats while a button is held, other alerts, and the master voice switch. The blue livery still needs a separate in-game test.
- If an original asset fingerprint changes, identify the affected exports and instructions before updating the code and tests. Never bypass checks or just replace a hash. Keep asset export indices, VM instruction addresses, and file offsets distinct.
- Preserve the DLC mount point, the empty registry inside the plugin, and the original entry order. Use the pinned `pako@1.0.11` to compress each block independently at level 6. If the compressed bytes differ, first determine whether the assets or the compressor changed.
