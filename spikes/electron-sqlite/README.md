# Electron SQLite check (Windows counters)

Confirms that Electron's built-in `node:sqlite` works on a counter, so no native database driver is needed. It creates an in-memory database only, so it writes nothing to disk and touches no shop data.

On each Windows counter, with Node.js 24+ installed, copy `check.cjs` into an empty folder, open PowerShell there and run:

```powershell
npx electron@45.4.1 check.cjs
```

Expected: a line starting `OK electron 45.4.1 node 24... sqlite 3...`. Any `FAIL` line means stop and report it.

Also record for each counter (fills the Unknown cells in [business decisions §2](../../docs/BUSINESS_DECISIONS.md)):

- Windows edition and version (`winver`)
- CPU, architecture (x64/ARM), RAM and free disk space (Settings → System → About / Storage)
- Scanner and printer models, and how each connects (USB or Bluetooth)
- Typical internet outages, and whether a UPS is present

Verified on macOS with Electron 45.4.1 on 2026-11-28 (SQLite 3.54.1). Not yet run on Windows.
