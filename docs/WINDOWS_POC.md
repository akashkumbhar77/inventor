# Windows Counter Test Install

**Status:** Test build only. Covers rollout steps 1–4 (hardware record, test installer, first-run setup, proof of concept), which fall under [delivery plan](DELIVERY_PLAN.md) Milestone 2 and [technology stack](TECH_STACK.md) §5. It is not a go-live: bills stay marked **TEST BILL – NOT VALID**, there is no sync, backup or at-rest encryption, and the installer is unsigned (a test-only deviation from TECH_STACK §2 "package a signed Windows build").

## 1. Build the installer (developer Mac or PC)

```sh
npm run dist:win
```

Output: `release/Stockroom-Counter-Setup-<version>.exe`, one installer for both x64 and ARM64 laptops (Windows picks the right one). It bundles `config/shop-profile.json`, so build from a copy with the correct shop details. Copy the file to each laptop by USB stick or a private shared folder; `release/` is git-ignored. `npm run dist:dir` builds an unpacked app for the current OS for quick local checks.

## 2. Before installing: record each laptop (step 1)

Open **PowerShell** on the laptop and run:

```powershell
$os = Get-CimInstance Win32_OperatingSystem; $cs = Get-CimInstance Win32_ComputerSystem; $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
"Windows: $($os.Caption) $($os.Version) build $($os.BuildNumber)"
"CPU: $($cpu.Name) ($env:PROCESSOR_ARCHITECTURE)"
"RAM GB: {0:N1}" -f ($cs.TotalPhysicalMemory / 1GB)
"Free disk C: GB: {0:N1}" -f ((Get-PSDrive C).Free / 1GB)
```

Then check by hand, and copy everything into [business decisions](BUSINESS_DECISIONS.md) §2:

- [ ] **S mode:** Settings → System → Activation. Windows 11 in S mode only runs Store apps, so the installer cannot run. Switching out of S mode is free but one-way.
- [ ] **Smart App Control:** Windows Security → App & browser control. If it is **On**, it may block this unsigned app with no override. If it blocks the installer, record that (it means a signed build is needed sooner).
- [ ] Printer model and connection, and that it prints a test page.
- [ ] Scanner model, connection (USB/Bluetooth/2.4 GHz), keyboard (HID) mode and Enter suffix.
- [ ] Internet connection type, and UPS present or not.

## 3. Install and set up

1. Double-click the installer. Windows SmartScreen will warn about an unknown publisher: choose **More info → Run anyway**. It installs for the current Windows user without admin rights and adds a Start menu and desktop shortcut.
2. **Before installing**, on the server computer (decided 2026-11-30: a new counter connects first):
   - start the sync server with `SYNC_HOST=0.0.0.0`, so laptops on the shop network can reach it
   - in the owner app, add the staff for that branch on the Staff page (at least one owner), with their PINs
   - on the Counters page, make a connection code for that branch
3. On first launch the counter shows **Connect this counter**. Enter the server address and connection code shown in the owner app. The branch comes from the code (bills are numbered `A/2026-27/0001` and `B/2026-27/0001`) and cannot be changed afterwards. The laptop needs to reach the server this once.
4. The staff appear on the sign-in screen after the first sync. Sign in with the PIN set in the owner app.

**If a laptop has to be restored from a backup copy of `counter.db`** (test builds only; a restore tool comes with backups in step 7). The database is encrypted with a key that only the same laptop and Windows account can unlock (decided 2026-12-04), so this works only for a backup taken on **that** laptop under **that** Windows user. A backup copied to another laptop cannot be opened.
1. Close the app and copy the backup over `%APPDATA%\Stockroom Counter\counter.db`, deleting any `counter.db-wal` and `counter.db-shm` next to it. Never delete `counter-key.json`.
2. Start the app. It notices the restore at once, even offline, because `counter-mark.json` (leave it in place; never copy it back from a backup) records further than the restored database: billing and stock changes stay stopped. With the server reachable, sign in as the owner and press Sync now; the strip says "Restored from a backup".
3. In the owner app make a connection code for that branch. On the counter choose **Connect to server** and enter it. The counter registers again as a replacement.
4. In the owner app, check **Sync issues** for "restore lost changes" and count that counter's stock.

The counter refuses to bill until step 3 is done, because a restored counter could otherwise reuse invoice numbers. This depends on `counter-mark.json` staying behind: restoring that file too, or deleting it, defeats the check.

Data lives in `%APPDATA%\Stockroom Counter\counter.db`, encrypted; its key is in `counter-key.json` next to it, itself protected by Windows for the signed-in user. Give each counter's Windows account a password (and turn on BitLocker where Windows Pro allows it): the key is only as safe as the Windows sign-in. The first start of a build from 2026-12-04 or later encrypts an older, unencrypted `counter.db` in place. Uninstalling keeps both files; reinstalling or upgrading picks them up again. To start over on a test laptop, uninstall, delete that folder, and reinstall.

While the counter is in test mode, sign-in does not expire after 24 hours (decided 2026-11-29, see business decisions §7). PINs and the 5-attempt lockout still apply, but without the daily expiry someone with the laptop can keep guessing PINs over many days, so keep test laptops with staff and use a PIN that is not easy to guess.

**Connecting a counter to production (live billing, from 2026-12-04):** use a fresh install. Production bills live, so a counter that still holds test bills from earlier testing is refused: uninstall, delete `%APPDATA%\Stockroom Counter`, reinstall, then connect. Once connected, the "TEST MODE" badge and the "TEST BILL" stamp disappear, and staff must sign in while the counter can reach the server at least once every 24 hours. Bills are titled "Bill" until the accountant signs off a sample.

**If a branch laptop fails and a new one replaces it:**
1. In the owner app, on **Counters**, revoke the failed counter. A branch can have only one connected counter; the new laptop is refused until the old one is revoked.
2. Make a connection code for that branch, install the app on the new laptop and connect it. It continues the branch's invoice and product numbers from the server.
3. If the failed laptop billed while offline before it failed, those bills never reached the server, and the new laptop can issue the same numbers again. Note the failed laptop's last printed invoice number and check it against the owner app.

## 4. Proof-of-concept checks (step 4)

Do these on **both** laptops and write down what you measure. Pass limits are agreed with the owner afterwards (TECH_STACK §5); do not treat these numbers as targets.

| # | Check | Record |
| --- | --- | --- |
| 1 | Installer runs (note any SmartScreen / Smart App Control prompt) | Yes/No, prompts seen |
| 2 | Connects with the code; staff appear; owner signs in | Yes/No |
| 3 | Cold start: time from double-click to the sign-in screen, after a reboot | Seconds |
| 4 | Turn Wi-Fi off, restart the app, sign in, add a product with stock, make a bill | Works offline? |
| 5 | Print the bill on the shop printer | Layout OK? |
| 6 | Stock → Test scanner: scan 3 different box barcodes; then scan one into a bill | All read? |
| 7 | Memory: Task Manager → Stockroom Counter (all processes) while billing | MB |
| 8 | Billing feel: search, add 5 items, take payment | Smooth / laggy |
| 9 | Restart Windows; open the app; the bill and stock from step 4 are still there | Yes/No |
| 10 | Upgrade: install the same or newer installer over the top; data still there | Yes/No |
| 11 | With the app open after a bill, hold the power button to force the laptop off; turn it on and reopen | Data intact? |

Report results back so the hardware table and the proof-of-concept gate can be updated. A failure in rows 1–4 or 9–10 blocks the pilot.

## Which version is installed

The counter shows its version at the bottom of the red bar on the left ("Version 0.1.2"), also on the sign-in screen, and it reports it to the owner's Counters page on every sync. Quote it when reporting a problem. A new installer must have a higher `version` in `package.json` so it upgrades in place.
