# Feature and Control Verification Matrix

**Product:** Vincent Display 1.0.0
**Reviewed:** 30 December 2026

This inventory lists the user-visible screens/controls, native capabilities and persistence features, with what was actually verified in this pass. It is not a replacement for interaction tests; the project has **no DOM/UI automation** and no instrumentation tests, so many implemented controls are marked **Not verified (runtime)**.

**Status vocabulary:** Verified · Partially verified · Not verified · Not applicable · Blocked.
**Scope tags:** Live (desktop or Android) · Preview (browser simulator) · Simulator only.

**Test methods referred to in the tables:** M1 = static source trace; M2 = `tsc --noEmit` / Vite production build; M3 = Vitest unit tests in `src/core/*.test.ts`; M4 = Kotlin JVM unit tests (`FrameStatsTest`); M5 = Gradle release build + `lintVitalRelease`; M6 = `aapt2` manifest dump / `apksigner` verification; M7 = app launch smoke + log read-back (source or packaged); M8 = prior real-device session recorded in `docs/audit-2026-12-30.md`; M9 = monitor run not performed (gap). `node --check` and PowerShell parser checks are syntax gates. Where a row is based only on M1/M2, the runtime status is **Not verified** even though the code exists.

---

## 1. Desktop shell and global controls

| Surface | Control / feature | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|---|
| Desktop window frame | Minimize / Maximize / Close buttons | Call `window.vincent.windowAction`; main window only | Not verified (runtime) | IPC sender check + build pass; not clicked in this pass. Frameless custom titlebar. |
| Desktop sidebar | Navigation: Overview, Calibrate, Colour, Displays, Reports, Settings | Switch main view | Not verified (runtime) | Build/typecheck pass; not clicked in this pass. |
| Desktop header/sidebar | Version badge `v1.0.0` | Read from `package.json` via Vite `__APP_VERSION__` | Verified (static/build) | Injected define + built bundle; matches Android `versionName`. |
| Electron main | IPC sender validation | Only main window may call privileged IPC; patch window only `patch-ready` | Verified (static/launch) | `isMainSender()` on link, ADB, display, patch, log, external-link, anchor and color handlers; `event.sender === patchWin.webContents` for ready; source launch clean. |
| Electron main | Navigation/window-open blocking | Patch window cannot navigate or open windows; main window opens external links via OS browser only | Verified (static/launch) | `setWindowOpenHandler` deny + `will-navigate` prevent on patch window; main-window handlers reviewed; launch clean. |
| Electron main | Link client | TCP `127.0.0.1:8787`; requestId matching; 25 s measure / 5 s end; 64 KiB cap; stale-socket guards | Verified (static/syntax) | Node syntax check; code trace. Socket-race fix not dynamically reproduced. |
| Electron main | ADB discovery/setup | Find adb via env/SDK/PATH; run `adb forward tcp:8787 tcp:8787`; actionable errors | Partially verified | Real Level B session earlier 30 Dec; not rerun this pass. |
| Electron main | Display enumeration | Physical-pixel display list with id/label/bounds/scale/refresh | Verified (launch log) | Source and packaged launches logged `Display 1 · primary · built-in 3841x2401@60 24-bit`; multi-monitor not tested. |
| Electron main | Ramp guard | Save ramp → set identity → read-back before patch window; restore on close/quit; crash markers | Partially verified | Helper/static tests earlier; forced-kill recovery recorded earlier 30 Dec; not run live in this pass. |
| Electron main | Logging | Bounded log under `%APPDATA%\Vincent Display\logs\vincent.log`; console logging guarded | Verified (launch/log) | New log lines written in source and packaged launches; no `[Error]` lines. |

---

## 2. Desktop — Overview

| Control / feature | Mode | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|---|
| Hero “Start a live session” / “Start a calibration” | Live / Preview | Go to live calibration wizard or simulated calibration | Not verified (runtime) | Code trace/build only. |
| Phone link panel: “Set up USB link” / “Set up USB link again” | Live | Run adb forward and connect; show Connected/Not connected, device/camera/bridge info | Partially verified | Link and UI worked in earlier 30 Dec Level B session; not clicked this pass. |
| Phone link panel: “Connect phone” | Live | Connect TCP without re-running adb setup | Not verified (runtime) | Code trace only. |
| Phone link panel: “Refresh” | Live | Re-poll link and displays | Not verified (runtime) | Code trace only. |
| Phone capability warning | Live | Show error when phone lacks `RAW_SENSOR` + `MANUAL_SENSOR` | Not verified (runtime) | Code trace only. |
| At-a-glance cards | Live / Preview | Latest session, average ΔE after, stored reports/anchors count, trust framework | Not verified (runtime) | Build/typecheck only. Live cards hide simulated ΔE where not applicable. |
| Three levels of trust section | Live / Preview | Explain Level A/B/C; in live build states A/B anchors and HDR not in this build; preview states simulated hardware | Verified (copy static trace) | Honesty copy fixed in this pass. |
| Display cards (live) / virtual displays (preview) | Live / Preview | Click to start session on that display | Not verified (runtime) | Code trace only. |
| Recent reports list | Live / Preview | Open saved session, label live/simulated, show gamma vs ΔE | Not verified (runtime) | Code trace/build. |
| Preview honesty notice | Preview | Clearly states simulator only, no real reference anchoring | Verified (copy static trace) | Copy fixed in this pass (`Calibration, simulated.`). |

---

## 3. Desktop — Calibrate (simulator / preview only)

| Control / feature | Mode | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|---|
| Four-step wizard: Display → Target → Anchor → Session | Preview | Simulated A/B/C journey | Verifiable only as simulator | `calibrate.tsx` is explicitly simulated; no live hardware path. |
| Display selection | Preview | Pick virtual display | Simulated only | Core `session.ts` covered by 23 tests. |
| Target selection | Preview | Pick SDR/HDR target for simulation | Simulated only | HDR refused only in live path; simulator may define HDR targets. |
| Anchor/trust selection | Preview | Select Level A/B/C and virtual anchor | Simulated only | Core gates covered by tests. |
| Run simulated session | Preview | Warm-up, measure, solve, apply, verify, gates | Verified (unit tests) | 23 session tests pass; not UI-clicked. |
| Result / save report | Preview | Persist simulated report; clearly marked simulated | Partially verified | Store/build pass; now revert control only shown for simulated reports. |

---

## 4. Desktop — Live Level C calibration

| Control / feature | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|
| Display under test selector | Choose a real display; explicit target only, no fallback to primary | Partially verified | UI code + strict helper display lookup from audit; not clicked this pass. |
| Phone link: Set up USB link / Connect only / Disconnect / Refresh displays | Establish or release phone link | Partially verified | Link worked in earlier Level B session; controls not all exercised this pass. |
| Target picker | SDR targets selectable; HDR10/HLG marked “Not in this build” and refused | Verified (core/static) | `live.ts` refuses HDR; tests cover refusal. |
| Placement guide | Ask user to confirm phone placement before start | Not verified (runtime) | UI code only. |
| Start session | Open patch window (ramp guard), run 40 patches, adapt exposure, enforce gates | Partially verified | Core covered by `live.test.ts` (23 tests); real Level C session evidence earlier 30 Dec, not on rebuilt artifacts. |
| Session progress/log | Show patch, exposure, noise, frames, log lines; “Cancel”/abort | Not verified (runtime) | UI code only. |
| Result screen | Show Level C diagnostic summary, save to reports | Partially verified | Core result shape tested; UI not exercised this pass. |
| Ramp guard failure message | Refuse session and name cause | Verified (static) | Helper/main logic from audit; not triggered this pass. |

---

## 5. Desktop — Colour (live Level B estimate)

| Control / feature | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|
| Display selector | Pick real display for patches | Partially verified | Real Level B session earlier 30 Dec. |
| Phone link controls (Set up USB link / Connect only / Disconnect / Refresh displays) | Same link as Level C | Partially verified | Real Level B session earlier 30 Dec. |
| Display anchor panel + “Read anchor again” (refresh) | Query Windows EDID + candidate ICCs; show source, EDID panel, factory file, white xy/y, lumi, native primaries | Verified (earlier host run) | Earlier `vincent:display-anchor` returned 2 EDIDs, 8 candidates, selected ASUS profile; not re-run this pass. |
| Placement guide | Confirm placement | Not verified (runtime) | UI code only. |
| Start colour measurement | Run 10 patches × 2 passes (20 readings), adapt exposure, fail fast on near-zero | Partially verified | Real-device full run earlier 30 Dec; core `colour.test.ts` 17 tests pass; not rerun on rebuilt APK/exe. |
| Abort/cancel | Abort run cleanly | Not verified (runtime) | Code trace only. |
| Result screen: “Validated” / “Not validated” chip, white point/CCT, primaries, gamut coverage, gates, per-patch table, anchor/method, matrix, limits | Present estimate with uncertainty and warnings | Partially verified | Real-device report rendered earlier 30 Dec; UI not re-exercised this pass. |
| “New measurement” | Reset to setup | Not verified (runtime) | Code trace only. |
| “Export JSON” | Download `vincent.colour/1` report | Not verified (runtime) | Code trace/build only. |
| “Copy JSON” | Copy report JSON to clipboard | Not verified (runtime) | Code trace only. |
| Save colour estimate to Reports | Persist as recent colour estimate | Verified (earlier real session) | Earlier 30 Dec report saved and opened. |

---

## 6. Desktop — Reports, Results and Profile panel

| Control / feature | Mode | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|---|
| Reports list: tone reports | Live / Preview | List saved Level C/simulated reports with verdict/date | Not verified (runtime) | Build/typecheck. |
| Reports list: “Colour estimates” | Live / Preview | List saved Level B reports | Verified (earlier) | Earlier 30 Dec Reports page opened saved colour estimate and showed gates/anchor/warnings. |
| Open report | Live / Preview | Open selected report | Partially verified | Earlier colour report open verified; tone report open not clicked this pass. |
| Delete report | Live / Preview | Remove saved report | Not verified (runtime) | Code trace only. |
| Revert simulated display | Preview only | Revert button appears **only** when `result.simulated`; chip “Simulated display reverted”; toast “Simulated display restored to its native state” | Verified (static/build) | Fix applied in `results.tsx` and `reports.tsx`; UI click not tested. |
| Export report JSON / Copy report | Live / Preview | Download or copy report | Not verified (runtime) | Code trace only. |
| Delete from report detail | Live / Preview | Delete stored report | Not verified (runtime) | Code trace only. |
| Result tabs (Overview/Accuracy/Tone/Profile/Gates/Details as applicable) | Live / Preview | Switch detail views | Not verified (runtime) | Code trace only. |
| Level C diagnostic content | Live / Preview | Gray tone relative to native white, channel reliability, additivity gate, fallback reason, no ΔE/nits/gamut claims | Verified (core tests/copy) | `live.test.ts`, `profile.test.ts`; UI copy traced. |
| Profile panel: ICC export | Live / Preview | Build Level C ICC (`buildLevelCProfile`) and export `.icc` to Downloads | Verified (core + probe) | `profile.test.ts`; LittleCMS probe opens profile; UI download not clicked this pass. |
| Profile panel: 1D LUT export | Live / Preview | Export `.cube` 4096 entries with stacking warning | Verified (core + probe) | `.cube` probe (4096 rows, endpoints, monotone); UI download not clicked. |
| Profile panel: “Set in Windows Color Management” | Live (Electron) | Install ICC, target display, set default, apply/read back ramp only if default; report outcome | Partially verified | Helper logic audited/validated earlier; not run in this pass. |
| Profile panel: “Restore <previous profile>” | Live (Electron) | Restore previous default ICC/ramp | Partially verified | Helper code/audit; not run in this pass. |
| Manual install instructions | Live / Preview | Show `colorcpl` steps | Verified (copy static trace) | Code trace. |
| Profile absence state | Preview/unsupported | Explain no Level C tone data | Not verified (runtime) | Code trace. |

---

## 7. Desktop — Displays

| Control / feature | Mode | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|---|
| Live display cards | Live | Show label, resolution, refresh, depth, scale; no HDR claim; “Use for session” selects display | Partially verified | Display list logged at launch; card interaction not clicked. |
| Live phone summary | Live | Show device, camera, RAW support, manual support, lens, RAW sizes, ISO/exposure range, OS build | Partially verified | Real Level B session earlier; now not rerun. |
| Live log buttons (Open log folder / Show log) | Live | Reveal log path/folder | Not verified (runtime) | Code trace only. |
| Preview hardware cards | Preview | Show virtual displays and virtual sensors; labelled “Simulated hardware” | Simulated only | Code trace; not runtime-clicked. |

---

## 8. Desktop — Settings

| Control / feature | Mode | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|---|
| About panel | Live / Preview | Version, creator, GitHub; “What runs for real in this build”, Level B meaning, “Not in this build” list | Verified (copy static trace) | Copy fixed this pass; version injected. |
| “What Level B means here” | Live / Preview | States factory ICC/EDID anchor fit, held-out checks; not colorimeter; preview simulated | Verified (copy static trace) | Fix applied. |
| App log path / “Show log” | Live | Show `%APPDATA%\Vincent Display\logs\vincent.log`; open folder | Not verified (runtime) | Code trace. |
| Android log location text | Live | Show phone log path | Verified (copy static trace) | Code trace. |
| Animation speed (Standard/Fast) | Preview | Change simulator pacing; disabled/absent in live | Not verified (runtime) | Code trace. |
| Data on this device → “Clear saved reports and anchors” | Preview | Clear tone reports, colour reports and anchors; disabled unless any stored data; toast matches | Partially verified | Logic fixed (`clearAnchors` wired; store/typecheck pass); UI not clicked. |
| Data on this device → “Clear saved reports” | Live | Clear tone and colour reports; does not touch logs or exports | Partially verified | Logic traced; UI not clicked. |
| Privacy note | Live / Preview | “Vincent Display does not upload anything. Reports, preferences and logs stay on this computer.” | Verified (copy/static trace) | No network code besides loopback link. |

---

## 9. Patch window

| Control / feature | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|
| Full-screen patch renderer (`patch.html` + `src/patch/main.ts`) | Paint one sRGB colour received via preload; no text/cursor/UI; report ready once | Partially verified | Real patch window used in earlier 30 Dec live session; launch smoke test; no visual test this pass. |
| Sandbox/security | `contextIsolation`, `sandbox`, no node integration; navigation/window-open denied; no privileged IPC from patch window | Verified (static/launch) | `main.cjs`; launch clean. |

---

## 10. Android — live camera app

| Surface | Control / feature | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|---|
| Shell | Bottom navigation: Meter, Checks, Device | Switch tabs; check-fail dot on Checks | Not verified (runtime) | Code trace/build; no instrumentation tests. |
| Meter tab | Camera/device summary button | Open Device tab | Not verified (runtime) | Code trace. |
| Meter tab | “Allow camera” | Request CAMERA permission | Not verified (runtime) | Permission flow code trace; earlier debug install had permission. |
| Meter tab | “Open camera” / “Close camera” (or equivalent) | Open Camera2 RAW; show cause/next action on failure; unsupported phone rejection | Partially verified | Debug build opened camera and passed read-back on Pixel 7a earlier 30 Dec; rebuilt release not installed. |
| Meter tab | Link server “Start link” / “Stop link” | Listen on 127.0.0.1:8787, send `hello`; show status | Partially verified | Link bridge 1.2.0 worked earlier 30 Dec; rebuilt release not installed. |
| Meter tab | Placement guide: “I'm ready” / confirm, “Change” | Mark placement confirmed; warns phone screen/glare/room light | Not verified (runtime) | UI code only. |
| Meter tab | Camera preview | Framing aid (JPEG ≤ 640 px, ≤ 1 every 250 ms; never used for readings) | Partially verified | Code trace; preview not verified in this pass. |
| Meter tab | Session live state | Show measuring patch, progress, readings, log; finished state “Sent to the PC.”; new session button | Partially verified | Earlier Level B real session ran 20 readings via this path; not rerun on rebuilt APK. |
| Checks tab | “Run checks” | Capability, PC link, camera permission, camera open + settings read-back; names cause and next action | Not verified (runtime) | Code trace; no device run this pass. |
| Checks tab | Dark frames “Run dark check” | 24 frames at 8 ms; noise limit 0.25 % full scale | Not verified (runtime) | Code trace; simulated checks are separate. |
| Device tab | Capability report | Show RAW/manual support, camera details, cause/next action if unsupported | Partially verified | Real device capabilities collected earlier; UI not exercised this pass. |
| Device tab | Link and log | Show link status/port/log path, refresh log; log tail | Not verified (runtime) | Code trace. |
| Device tab | Trust levels explainer | Describe how PC anchor sets level; live build says what is not available | Verified (copy static trace) | Code trace. |
| Native bridge (`VincentBridge`) | JS bridge methods | Permission, info, capabilities, open/close, measure, preview, link, log; validates requestId/busy/exposure/window | Verified (static/build) | Kotlin compiles; release/JVM builds pass; main paths exercised on debug device earlier; new release not installed. |
| Native capture (`CaptureEngine`) | RAW capture + read-back + stats | Manual RAW, AWB off, ISO min, read-back enforcement, centre-circle stats | Partially verified | Pixel 7a debug session earlier; 13 JVM `FrameStatsTest` tests pass. |
| Native `LinkServer` | TCP server | Loopback 8787, one client, newline JSON, generation guard | Partially verified | Real Level B session earlier; no instrumentation test. |
| Native `MainActivity` | WebView | HTTPS asset origin, JS/DOM storage on, file/content access off; WebView debugging only when debuggable | Verified (static/build) | Release manifest has no `debuggable`; code gated on `FLAG_DEBUGGABLE`; device runtime not re-tested. |
| Native logging (`VincentLog`) | File log | Write bounded tail to app external files dir | Partially verified | Log path used earlier; not inspected this pass. |

---

## 11. Android — browser preview (simulator only)

| Control / feature | Scope | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|---|
| `mobile.html` in plain browser → `SimApp` | Simulator only | Virtual phone camera, simulated checks, meter and device UI | Simulated only | `isNative()` switches to LiveApp when bridge present; not runtime-clicked this pass. |
| Simulated checks (capability, read-back, dark, flicker, linearity, placement) | Simulator only | Demonstrate check flows against virtual camera | Simulated only | Not live evidence; cannot be cited for phone verification. |

---

## 12. Build, packaging and native features (non-UI)

| Feature | Intended behaviour | Verified status | Evidence / test method / gap |
|---|---|---|---|
| `npm run typecheck` | Strict TypeScript, no errors | Verified | Pass. |
| `npm run test` / `npx vitest run` | 166 tests across 6 files | Verified | 166 passed. |
| `npm run build` | Typecheck + Vite production build, version injected | Verified | Pass; `dist/` rebuilt. |
| `npm run dist:win` | Typecheck + build + electron-builder portable x64 | Verified (built, unsigned) | 93,158,413-byte exe (SHA-256 `B680C48D…83EC4`); signing skipped. |
| Portable exe launch | App starts and logs display list | Partially verified | 12 s smoke launch, four processes alive, log clean; killed. |
| Gradle wrapper | Pinned 8.11.1 scripts/jar | Not verified (bootstrap) | Download from services.gradle.org failed in environment; local Gradle 8.11.1 used. |
| `testDebugUnitTest` | 13 JVM FrameStats tests | Verified (local Gradle) | BUILD SUCCESSFUL; 13 tests, 0 failures. |
| `assembleRelease` | Signed if credentials configured, non-debuggable, lint vital | Verified (build) | BUILD SUCCESSFUL; APK 5,929,810 bytes; manifest no debuggable; signed with old exposed key; not installed. |
| Android signing config | Read from gitignored `keystore.properties` or env vars; unsigned if absent | Verified (build/static) | Release built signed via local `android/keystore.properties`; key rotation still required. |
| Release APK on device | Install and run release build on phone | Blocked | No phone attached. |
| Live Level C/B on rebuilt APK + packaged exe | Hardware end-to-end on final artifacts | Blocked | No phone; hardware pass outstanding. |
| Windows code signing | Authenticode-signed exe | Not applicable (not configured) / Blocked on certificate | electron-builder reported signing skipped. |
