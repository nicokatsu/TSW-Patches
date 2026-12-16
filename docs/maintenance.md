# Maintenance notes

## Handover baseline for 2026-12-16

Both patches were built directly from original TSW 7 assets using Bun 1.4.0-canary.1 and TypeScript 5.9.3. Both pak files now have unversioned filenames and match their pre-migration releases byte for byte. `check` and `verify` use the release SHA-256 hashes defined for [mu](../mods/mu/target.ts) and [br145](../mods/br145/target.ts).

| Target | File size | Verification results |
| --- | ---: | --- |
| Class 70 / 66 v3.1 | 164717 bytes | 5 entries. The logic matches v3 with debug labels. Both cabs use the original handle text again. |
| BR 145 Expert v3 | 30918 bytes | 3 entries. Retains the v2 voice changes and uses the same package layout as the Class 70 patch. |

The pak writer uses `pako@1.0.11` and calls `deflate` independently for each 64 KiB block at level 6. A different compressor may produce different bytes. When upgrading dependencies, check the pre-migration hash of the synthetic package in `tests/tools.test.ts` as well as both release hashes.

Older debugging scripts depended on earlier patches and local checkpoints. This project builds the final patches directly from the original Blueprints. It includes no tools for inspecting game memory or reading saved games.

## Code layout

| File | Responsibilities |
| --- | --- |
| `run.ps1` | Forward arguments and exit codes, and ask Windows for the Documents folder during installation. |
| `tswfix/cli.ts` | Parse arguments, locate files, and dispatch commands. Verify all selected packages before writing any of them during installation. |
| `tswfix/model.ts` and `tswfix/targets.ts` | Define the target interface, register CLI targets, and set the batch execution order. |
| `tswfix/build.ts` | Read original assets, validate inputs, control package entry order, verify releases, and write output. |
| `tswfix/binary.ts` | Read large packages by offset, read in-memory buffers, and handle little-endian integers and Unreal Engine strings. |
| `tswfix/pak.ts` | Read the unencrypted v10 and v11 indexes used here. Write v11 packages with Zlib compression, 2 KiB alignment, and 64 KiB blocks. |
| `tswfix/asset.ts` | Handle split uasset and uexp files, name and export tables, and data boundaries. |
| `tswfix/decoder.ts` and `vm.ts` | Decode only the required Kismet instructions, track serialized lengths and VM addresses, and relocate branches. |
| `tswfix/replay.ts` | Run instructions decoded from the package. Share branch, stack, and arithmetic logic across modules. Each locomotive module simulates the native calls it needs. |
| `mods/<target>/target.ts` | Define the target name, version, paths, input fingerprints, output baseline, and entry points for patching and replay. |
| `mods/<target>/patch.ts` | Apply Blueprint changes and check the affected exports. |
| `mods/<target>/replay.ts` | Decode and replay the new pak file, simulating selected native game calls. |
| `tests/` | Test shared tools, target registration, and command dispatch with synthetic data. |

The mount point is `../../../TS2Prototype/Plugins/DLC/`. The first entry in each package is the plugin's `AssetRegistry.bin`. The build stops if the original DLC already contains a registry at that path. Each build reads back the files, verifies the hash and directory indexes, and checks that only permitted exports changed. The tools support only the TSW asset layouts verified so far.

## Adding a patch

1. Create `target.ts`, `patch.ts`, `replay.ts`, and `README.md` under `mods/<target>/`. Pick a unique CLI name. Reserve `all` for batch operations.
2. Define a `Target` object using [BR 145](../mods/br145/target.ts) as a reference. For each Blueprint, store its `key`, `path`, and SHA-256 hashes for `header` and `body` in the `inputs` array in package order. Store fingerprints for required base game assets in `core`. Choose a unique `filename` without a version number and store the version separately in `version`. Keep `seedText` unchanged across releases because it determines the index seed.
3. Implement `patch(key, asset, coreNames)` to return the modified `Asset` and `replay(content, assets, requireReceivers)` to check behavior using assets read back from the package. Assign these functions to the target's `patch` and `replay` properties, respectively. Enable `supportsReceivers` only for targets that need paired replay with Class 66 receivers.
4. Import the new target in `tswfix/targets.ts` and add it to the registry. Add synthetic tests under `tests/` and update the target list in the root README and the module documentation.
5. From the repository root, run `.\run.ps1 test`, `.\run.ps1 inspect <target>`, `.\run.ps1 replay <target>`, and `.\run.ps1 build <target>` in order. After confirming the expected behavior and release baseline, run `.\run.ps1 check all --require-receivers`, `.\run.ps1 build all`, and `.\run.ps1 verify all`. If DLCs are missing, test the available targets and record any gaps.

## Class 70 / 66 multiple-unit operation

The original Class 70 references `US_Standard27Pin`. The patch switches the Class 70 to `UK_E006_27Way`, the cable type used by the Class 66 receivers in the tests. It preserves the Class 70's original connection group. On each traction update, the lead locomotive reads the switch states again before sending the throttle notch. Direction depends on the game's cable orientation mapping.

The signal numbers below are internal game enum values.

| Number | Signal |
| --- | --- |
| 0 | LocalControl |
| 2, 3 | Forward, reverse |
| 4 | Throttle notch. Multiply the 0–1 control value by 8 when sending and divide by 8 when receiving. |
| 6 | GeneratorField |
| 7 | Sanding |
| 9 | EngineStop |
| 12, 13 | EngineRun, FuelPump |

- In `CL70_FL_RVM`, the patch changes exports 215, 219, 220, 222, 233, 234, and 407. Exports 231 and 232 supply the original instructions for lead control and signal transmission. The serialized data for the original handles (390 and 401) and rear cable (406) stays unchanged.
- In `BP_CL70_FL_DriverAI`, the patch changes exports 24 and 27 to align the pins and throttle notch range used by AI broadcasts.
- Braking and power reduction stay local to the locomotive. Never route unmatched US signals to unused UK pins.
- Replay covers 36 combinations of cab, direction, and throttle notch plus 8 local braking cases. Each Class 66 receiver runs 192 notch transitions and 3 switch-off cases. CL-Aggregates covers 252 interlock combinations and EastCoastway covers 216. The original EastCoastway `UpdateThrottle` does not read the same traction lock.
- Replay models the cable as a parameter table and reads the direction mapping from the base game. It assumes a connected cable, an active cab, and slow speed mode off. It simulates only part of the physics and audio systems. In paired tests, the Class 70 sends and the Class 66 receives. Separate tests cover the Class 70 as a receiver and the AI logic.

### In-game regression tests

Exit the game, keep only one copy of the patch, and start a new service or create a new consist. Test 70 → 66, 66 → 70, and 70 → 70 separately. Record the Class 66 DLC where applicable, locomotive orientation, active cab, and the trailing locomotive's RPM and traction current. Check increases in throttle notch, return to idle, direction changes, and switching off the generator field.

Previous user tests confirmed that the gauges responded in all three combinations. Actual tractive effort from the trailing locomotive remains unmeasured. If the results look wrong, first check for other mods overriding the same RVM.

## BR 145 Expert voice logic

The patch changes only two exports in `CRG_DB_BR145_Expert/Content/Audio/Components/BP_CRG_DB_BR145_BSAAS`.

- **Export 31** — `IsAnyPzbButtonHoldDown` treats a button as held only if the voice component recorded a press and the PZB service still reports that same button as pressed. If the service is invalid, repeats stop and one-off prompts still play.
- **Export 9** — `Update` separates the queue of one-off prompts from repeats triggered by holding a button. It handles legacy loop markers of 100 or higher in older saves and preserves the original announcement order and other voice loops.

Replay covers 60 queue overlaps, 8 button releases, and 192 normal sequences. It also checks legacy counts, starting and stopping SIFA and ZWB, short and held presses, and an invalid service. These tests check the event queue. They cannot confirm what the player hears.

### In-game audio tests

A report for an older version described the patch working on the red livery and failing on the blue one. Coverage across liveries in v3 remains unconfirmed. Record the vehicle definition and actual livery separately for DB, RBH, and DB NVP.

For each variant, try a short press, then hold Override while passing an active magnet in the game and release it afterward. Test an overlapping Acknowledge press, switch voice output off and back on, and check the next SIFA prompt. If only one variant fails, start by checking its audio component references and any other packages that override them.

## After a game update

1. Use `inspect` to compare the original entries and record the old and new hashes. If an input changes, assume its old offsets no longer apply.
2. Use `Pak.get` and `new Asset(header, body)` to examine the new file's `exports`, `imports`, names, and component locations. Confirm export indices by function name. Use `decode(asset, index)` to read instructions by VM address and inspect `text`, `next`, `target`, and `raw`. Check value offsets, context lengths, and branch targets against the patch module.
3. Update the reviewed input fingerprints, any affected mappings, and the relevant tests. Run `replay` before `build`. If a compression library change appears to be the only reason the package hash differs, use `unpack(data, target)` to compare each Blueprint's header and body separately. A changed hash alone does not establish a verified release.
4. After the changes pass in-game regression tests, update the version, output hashes, and these notes. Keep the existing filenames. Finally, run `bun run typecheck`, `test`, `check`, and `verify`.
