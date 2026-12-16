# BR 145 Expert voice patch

`br145` v3 stops the ZBF announcement from repeating after you release a button. The patch changes only the BSAAS voice component. It reads the PZB button state and preserves one-off announcements, normal repeats while a button is held, and other voice prompts.

Building the patch requires the TSW 7 base game and `BR145Expert`. Run the following commands from the repository root.

```powershell
.\run.cmd inspect br145
.\run.cmd check br145
.\run.cmd build br145
.\run.cmd verify br145
```

The build writes `dist/!TSWMod_BR145Expert_ZBF_v3.pak`. Before making changes, review the [input fingerprints and release baseline](target.py), [Blueprint changes](patch.py), and [offline replay](replay.py). Offline replay checks the event queue. Follow the [maintenance notes](../../docs/maintenance.md) to check the actual audio and differences between liveries in the game.
