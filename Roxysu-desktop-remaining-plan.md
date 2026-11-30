# Roxysu desktop shell: remaining deep-dive work

- **Repo:** `Yon-Luc/Roxysu`
- **Branch:** `fix/desktop-deepdive`, merged into `play/rune-migration`
- **Source:** `/workspace/Roxysu-desktop-deepdive.md` (DD-1 to DD-25)

**Done on the branch:** DD-1, DD-2, DD-3, DD-4, DD-5, DD-6, DD-7, DD-8, DD-9 and DD-10. There are partial fixes too:
- DD-23: a missing UI build now goes through the fatal dialog.
- DD-19: the "no Quit / Open logs during a long wait" part is covered by the DD-3 dialog for every fatal path.

The rest is below.

**Scales:**
- Priority: P1 = next, P2 = soon, P3 = whenever.
- Effort: S < 1 h, M = half a day, L = a day or more, including tests.
- Risk is the chance of a regression.

## 1. Remaining items

| ID | Pri | Effort | Risk | Action |
|----|-----|--------|------|--------|
| DD-10b | P1 | M | Low | Show the parked state in Settings. |
| DD-11 | P1 | S + L (Windows) | Med | Await `shutdown()` before `quitAndInstall`, then decide on an NSIS kill macro. |
| DD-12 | P2 | S | Low | Stop the two startup continuations after a boot crash. |
| DD-25 | P2 | S | Low | Use a monotonic clock for durations. |
| DD-21 | P2 | S | Low | Strip the wrapper's `LD_LIBRARY_PATH` from the overlay env. |
| DD-20 | P2 | S (+ decision) | Low / Med | `second-instance` show/flash; userData isolation needs a decision. |
| DD-17 | P2 | S | Low | Validate clipboard bytes before allocating. |
| DD-18 | P2 | S | Low | Redact URLs in `openExternalSafe` logs. |
| DD-22 | P3 | S | Low | Updater: throttled progress logs, a 6 h re-check, a parented dialog. |
| DD-13 | P3 | S | Low | 50 ms healthz poll for the first 5 s. |
| DD-14 | P3 | M | Low | Lighter overlay poll. |
| DD-15 | P3 | S | Low (product) | Clear the HTTP cache only on epoch change. |
| DD-16 | P3 | S | Low (product) | `spellcheck: false`. |
| DD-19 | P3 | S | Low | Splash a11y and i18n. |
| DD-23 | P3 | S | Low | Check that a child's `cwd` exists. |
| DD-24 | P3 | S | Low | Delete dead files; write the marker once. |

### What each action involves

**DD-10b: overlay parked state in Settings.**
- The shell already parks the overlay (exit 78, or 5 quick crashes), but only logs it.
- Fix: the shell writes `{state, reason, at}` to a small JSON file in the data dir, and the server serves it as `GET /api/overlay/host-status`.
- The overlay Settings section shows "Overlay unavailable on this desktop (no layer-shell)" or "Overlay stopped after repeated crashes — Restart", with i18n in 4 languages.
- Needs a server route plus tests, a UI line, and a desktop write in `watchOverlayHostSetting`.

**DD-11: Windows auto-update vs live children.**
- The safe half: inject `beforeInstall: shutdown` into `startAutoUpdate`, and await it before `autoUpdater.quitAndInstall(true, true)`.
  - The children must release `resources\node\node.exe` and the native `.node` files before NSIS replaces them.
  - Unit-test it with a mocked `autoUpdater`.
- The Windows-only half: an `nsis.include` `customCheckAppRunning` macro that kills `RoxysuApp.exe` and any `node.exe` under `$INSTDIR`. It can only be checked on a Windows VM.

**DD-12: two startup continuations after a boot crash.**
- Give the first `waitForServer` a `waitId`.
- Run `finishStartup()` behind a once-guard, so only one path does `loadURL` → realm → overlay → updater.
- Abort the old `startupAbort` before replacing it.
- Set `serverHealthyAt` only when `childIsAlive(serverChild)`.
- Unit-test the once-guard. Re-run the "crash on first boot" stub (`stub-flaky.js`) and expect one `loadURL`.

**DD-25: monotonic clock for durations.**
- Use `performance.now()` in:
  - `waitForServer`'s timeout;
  - the server and realm uptime and health stamps;
  - the overlay spawn and exit stamps.
- Keep `Date.now()` only for log stamps.
- Today a laptop suspend or an NTP step during startup can trip the 180 s health timeout and the fatal dialog.
- Unit-test with an injected clock. Suspend itself is not testable on the box.

**DD-21: overlay library path.**
- `spawnOverlayHost` should pass an env without `LD_LIBRARY_PATH` when `ROXYSU_RESOURCES` is set, or use `ROXYSU_OVERLAY_LIBRARY_PATH` when given.
- Today WebKitGTK inherits the Nix wrapper's libstdc++/icu/openssl path, ahead of its own RUNPATH.
- Pure `overlayEnv(env)` helper plus a test. Check on NixOS by building the package and opening the overlay.

**DD-20: second launch and profile isolation.**
- Low risk: in `second-instance`, call `show()`, `focus()` and `flashFrame(true)`, so a second launch on Wayland or Plasma at least flags the window.
- Needs a decision: when `ROXYSU_DATA_DIR` is set, also move Electron's userData. That gives a separate lock, cache and localStorage, so a dev build and the installed app could run side by side. It changes where the profile lives, and existing dev profiles would lose their localStorage (language, sidebar, window state).

**DD-17: clipboard IPC.**
- Extract `toImageBuffer(bytes)`. It accepts only Buffer / ArrayBuffer / Uint8Array, wraps them without copying, and checks the 15 MB cap *before* allocating.
- Unit-test with array-likes, typed arrays and oversize inputs.

**DD-18: URLs in logs.**
- `openExternalSafe` should log only `origin + pathname`. Today OAuth `state`, tokens and search terms land in `desktop.log`, which users attach to bug reports.
- Add a `redactUrlForLog` in `urlPolicy.js` plus tests, and use it for every logged URL (`loadURL`, overlay `hostUrl`).

**DD-22: updater details.**
- Log download progress only in 10 % steps; it currently does one sync write per event.
- Re-check for updates every 6 h (`unref`'d interval).
- Parent the update dialog to the focused window so it can't open behind it on Windows.

**DD-13: healthz poll.**
- `retryDelayMs` of 50 ms for the first 5 s, then 250 ms.
- Saves about 125 ms on average at cold start.
- Test the schedule with an injected clock.

**DD-14: overlay poll weight.**
- Add `GET /api/overlay/host-config`, which returns only `{enabled, hostUrl, output, restartAt}` with an ETag and 304 support.
- Poll every 10 s while the overlay is disabled.
- Needs a server route plus tests and a policy test for the interval.
- It only matters on Linux/Wayland with the overlay bundled (about 82 MB/day of loopback, estimated).

**DD-15: HTTP cache clear.** Make the token only `CACHE_EPOCH`, not `version:epoch`, so updates stop wiping the HTTP cache. Hashed asset URLs already change per build. Small product call (see section 2).

**DD-16: spellcheck.** Set `spellcheck: false` in `webPreferences`. Users lose red squiggles in session or collection names. Small product call.

**DD-19: splash.**
- Add `role="status" aria-live="polite"` on `#status`.
- Pick 4-language status strings by `app.getLocale()` and set `<html lang>`.
- Mark buttons, if any, as no-drag.

**DD-23: missing cwd.** In `spawnNodeEntry`, check `fs.existsSync(cwd)` and log `cwd missing: …` instead of the misleading `spawn …/electron ENOENT`.

**DD-24: cleanup.**
- Delete the unreferenced `apps/desktop/index.html` and `renderer.js`.
- Write the window-ready marker once per start (it is written twice today).

## 2. Needs a user decision

- **DD-20 userData isolation:** changes where the Chromium profile lives whenever `ROXYSU_DATA_DIR` is set.
- **DD-11 NSIS kill macro:** kills processes by image name under `$INSTDIR`. It is blunt, and only testable on Windows.
- **DD-15 / DD-16:** keep or drop the per-update cache wipe, and keep or drop spellcheck.
- **DD-10b:** wording and placement of the "overlay unavailable" message in Settings.
- **Overlay binary compatibility:** the shell now passes `--exit-on-stdin-eof`. An old overlay binary given through `ROXYSU_OVERLAY_BIN` would reject the flag and exit 2. That counts as a crash, so it backs off and then parks. Decide whether to probe `--help` first or just document it.

## 3. Needs Windows / Plasma / real-GPU testing

- **Windows:**
  - DD-4: quit, update and respawn should run the server's graceful shutdown via stdin EOF (look for `shutting down (parent-exit)` in server.log).
  - DD-1: orphans after a Task Manager "End task" on RoxysuApp.exe. A pipe EOF should still reach the children.
  - DD-11: auto-update from N-1 to N while a sync is running.
  - DD-3: dialog look.
  - DD-8: window restore on multi-monitor and mixed DPI.
- **KDE Plasma (Wayland):**
  - DD-10: the overlay runs; a forced crash backs off.
  - DD-20: what a second launch does visibly.
  - DD-8: size and maximized restore. Position is ignored on Wayland by design.
- **GNOME Wayland:** the overlay should exit 78 once and park, with no loop.
- **Real GPU:** DD-7 renderer crash / unresponsive behaviour with heavy charts or video export.

## 4. Manual test checklist for what was fixed

1. **DD-1 orphans:**
   - Start Roxysu, then kill the main process hard (`kill -9` / Task Manager → End task on RoxysuApp.exe).
   - Within about 3 s no `node` server/realm-reader or overlay remains, and port 4321 is free.
   - server.log shows `shutting down (parent-exit)`.
2. **DD-2 / DD-3 stale server:**
   - Keep a server from another launch on 4321 (or any program on that port), then start Roxysu.
   - Within about 1 s an error dialog says port 4321 is in use and names the owner.
   - Open logs folder, Retry and Quit all work.
3. **DD-3 other paths:** rename the UI build (`dist/public`) and start. You get the dialog, not a silent exit.
4. **DD-4 graceful quit:**
   - Quit normally.
   - server.log ends with `shutting down…`. On Windows this is the key check: before the fix it never appeared.
5. **DD-5 log cap:** a very noisy server never grows `logs/server.log` far past 10 MiB. `server.log.1` holds the previous chunk.
6. **DD-6 server crash:**
   - On `#/sessions`, kill the server process.
   - A top banner reads "Local server stopped — restarting (attempt 1 of 6)…" in the UI language.
   - After about 2–3 s the page reloads, still on `#/sessions`.
7. **DD-7 renderer crash:**
   - Crash the renderer (Task Manager → kill the renderer process).
   - The page reloads on the same route about 1 s later.
   - 4 crashes within a minute show the fatal dialog.
8. **DD-8 window state:**
   - Move, resize or maximize, quit and relaunch. The window returns to the same place, size and state.
   - Unplug the second monitor and relaunch: the window opens on the remaining one.
   - The window can't be shrunk below 960×600.
9. **DD-9 shortcuts:**
   - Ctrl + = / − / 0 zoom, and the zoom survives a relaunch.
   - Ctrl+R and F5 reload; F11 toggles fullscreen.
   - Ctrl+K still opens the command palette.
10. **DD-10 overlay:**
    - On GNOME, `overlay.log` shows one start and `desktop.log` says "overlay parked … exit 78". There are no repeated spawns.
    - On Plasma or sway, killing the overlay repeatedly backs off (16 s, 48 s, …) and then parks.
    - The Restart overlay button brings it back.
