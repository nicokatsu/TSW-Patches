# BR 145 Expert voice patch

`br145` v3 stops the ZBF announcement from repeating after you release a button. The patch changes only the BSAAS voice component. It reads the PZB button state and preserves one-off announcements, normal repeats while a button is held, and other voice prompts.

Building the patch requires the TSW 7 base game and `BR145Expert`. Run `bun install` once from the repository root, then run the following commands.

```powershell
.\run.ps1 inspect br145
.\run.ps1 check br145
.\run.ps1 build br145
.\run.ps1 verify br145
```

The build writes `dist/!TSWMod_BR145Expert_ZBF.pak`. Before making changes, review the [input fingerprints and release baseline](target.ts), [Blueprint changes](patch.ts), and [offline replay](replay.ts). Offline replay checks the event queue. Follow the [maintenance notes](../../docs/maintenance.md) to check the actual audio and differences between liveries in the game.
