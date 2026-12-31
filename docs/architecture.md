# Architecture Overview

Vincent Display is three deliverable programs built from one repository:

1. **Windows desktop app** (Electron) — owns displays, full-screen patch window, Windows Color Management, EDID/ICC anchor discovery, reports and profiles.
2. **Android capture app** (WebView + Kotlin) — owns the camera (Camera2 RAW), RAW frame statistics and the phone-side TCP link server.
3. **Browser preview** (Vite dev/build output) — deterministic simulator of the full pipeline; no real hardware access.

A pure TypeScript core (`src/core/`) is shared by all three and is the only place measurement and colour science live.

---

## 1. Module map and boundaries

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ src/core/  (pure TypeScript, deterministic, unit-tested; no DOM/Node APIs)  │
│                                                                             │
│ color.ts ─ targets.ts ─ math.ts ─ lut.ts      colour science, targets, LUTs │
│                                                                             │
│ simulator.ts ─ session.ts                     virtual hardware + A/B/C model │
│                                               solver, gates, additivity     │
│ live.ts                                       live Level C protocol + run   │
│ profile.ts                                    Level C profile, ICC, 1D cube  │
│ display-anchor.ts                             EDID + factory ICC decoding   │
│ camera-colour.ts ─ colour-session.ts          Level B fit, gates, run       │
└───────────────▲───────────────────────────────▲─────────────────────────────┘
                │ imports                       │ imports
┌───────────────┴───────────────┐   ┌───────────┴─────────────────────────────┐
│ src/ui/  (desktop + preview)  │   │ src/mobile/  (Android WebView + preview)│
│ App.tsx, overview, calibrate, │   │ App.tsx → LiveApp.tsx | SimApp.tsx      │
│ Calibration, Onboarding,      │   │ meter, checks, device, preview, ui      │
│ PlacementGuide, LiveDisplays, │   │ native.ts (window.VincentNative bridge) │
│ reports, results, settings,   │   │                                         │
│ charts, store (localStorage)  │   └───────────▲─────────────────────────────┘
└───────────────▲───────────────┘               │ https://appassets.androidplatform.net
                │ window.vincent    ┌───────────┴─────────────────────────────┐
┌───────────────┴───────────────┐   │ android/  (Kotlin)                      │
                │ window.vincent    │ MainActivity, VincentBridge,            │
┌───────────────┴───────────────┐   │ CaptureEngine, FrameStats, LinkServer,  │
│ electron/preload.cjs          │   │ VincentLog                              │
│ contextBridge (contextIsolation│  └─────────────────────────────────────────┘
│ + sandbox, no nodeIntegration)│
└───────────────▲───────────────┘
                │ ipcRenderer.invoke / send
┌───────────────┴─────────────────────────────────────────────────────────────┐
│ electron/main.cjs  (Electron main process)                                  │
│  windows · IPC sender checks · link TCP client · Wi-Fi / hotspot discovery  │
│  patch window + ramp guard (safety/recovery) · display enumeration          │
│  color-profile.ps1 (Windows Color Management) · display-anchor.ps1 (read)   │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 1.1 Shared core (`src/core/`)

| Module | Responsibility |
|---|---|
| `color.ts` | sRGB/XYZ/xy/Lab conversions, CIEDE2000, ΔE ITP, PQ, BT.1886, Bradford adaptation, gamut coverage. |
| `targets.ts` | Target definitions (SDR tone curves/white targets; HDR targets defined but refused in live sessions). |
| `math.ts`, `lut.ts` | Matrix/linear algebra helpers; 3D LUT construction and `.cube` writer (simulated anchored sessions) and 1D LUT writer (Level C). |
| `brand.ts` | Shared name, credit and trust-level wording used by the desktop and Android UI. |
| `update.ts` | Repository links, release check result type and version comparison. |
| `simulator.ts` | Virtual displays, virtual RAW phones and anchor profiles for the browser preview and deterministic tests. |
| `session.ts` | Anchored A/B/C simulator pipeline: warm-up, preflight, measurement, solve, correction, verification, gates; exports `additivityFromFullDrives()` shared with live logic. |
| `live.ts` | Live Level C session: wire types, 40-patch pattern (15 gray + 24 channel + 1 drift white), black subtraction, exposure prediction, `requestId`/`patchId` matching, full-drive additivity gate, warnings. |
| `profile.ts` | Level C profile builder: PCHIP curve interpolation/inversion, additivity re-check (gate limit capped at 2 %), ICC v2.1 writer with 16-bit `vcgt`, 1D `.cube` export, limits text. |
| `display-anchor.ts` | EDID decoding (including FE/FC panel name), ICC `chad` undo to native primaries, factory luminance, candidate filtering (rejects printer/non-monitor/tone-only app profiles). |
| `camera-colour.ts` | 3×3 camera-rate → XYZ least-squares fit, held-out validation, repeatability, condition number, `COLOUR_GATES`, factory-matrix cross-check (never used in reported values). |
| `colour-session.ts` | Level B live run: 10 patches × 2 passes, exposure search, fail-fast on near-zero frames, report assembly (`vincent.colour/1`). |

**Boundary rule:** UI and Kotlin never implement colour maths. The Android side only turns RAW frames into statistics; the Electron side only orchestrates OS integration; all decisions and claims are computed in `src/core`.

### 1.2 Desktop UI (`src/ui/`)

- `App.tsx` — shell, navigation (Overview, Calibrate, Colour, Displays, Reports, Settings), persisted state (reports, colour reports, anchors, prefs via `store.ts` → `localStorage`), first-launch onboarding (`Onboarding.tsx`, gated by `prefs.onboarded`), toasts, link polling, live vs preview switch (`window.vincent?.live`), version injected at build time.
- `Onboarding.tsx` — five-slide first-launch tutorial (welcome, Wi-Fi/hotspot connection, phone placement, measurement run, result) with keyboard navigation, skip and step dots; replayable from Settings.
- `overview.tsx` — hero, phone-link controls (live; automatic **Find my phone** plus manual phone-address fallback), displays/virtual displays, trust-level explanation, recent sessions.
- `calibrate.tsx` — **simulated** A/B/C session flow (display → target → anchor → run → result).
- `LiveCalibrate.tsx` — **live** Level C flow (setup → target → session → result): Wi-Fi link, display choice, placement guide, session run, ramp-guard errors.
- `ColourMeasure.tsx` — **live** Level B flow (setup → run → result): display, phone link, anchor discovery/selection, placement, measurement, saving a colour report.
- `ColourReportView.tsx`, `ProfilePanel.tsx`, `SamplePreview.tsx`, `results.tsx`, `reports.tsx` — report rendering, per-tab detail (accuracy, tone, profile, gates, details), export (JSON, ICC, `.cube`), Windows Color Management install/restore, report history. `SamplePreview.tsx` draws the before/after split picture from `src/assets/sample-scene.jpg` (embedded as a data URL so the canvas stays readable in Electron) and falls back to a painted scene if the photo cannot load.
- `displays.tsx` / `LiveDisplays.tsx` — virtual hardware (preview) / real displays + log path (live).
- `PlacementGuide.tsx`, `charts.tsx`, `common.tsx`, `icons.tsx`, `util.ts` — shared presentation and SVG chart/glyph components (no external images). `PlacementGuide.tsx` exports the animated placement illustration (phone sliding into position, camera aligned with the screen centre, sight lines and a 5–15 cm cue) shared with the Android UI; CSS animations are disabled under `prefers-reduced-motion`.
- `settings.tsx` — about, update check (GitHub latest release via `window.vincent.checkUpdate`), repository link, data-on-device controls, diagnostics log path (live), simulator pacing (preview).

### 1.3 Electron shell (`electron/`)

- `main.cjs` (single main process, ~1000 lines):
  - creates the frameless main window (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`) and the full-screen patch window with the same sandbox flags;
  - **IPC sender validation** — all privileged `ipcMain.handle` channels accept calls only from the main window's `webContents`; the patch window may only report `patch-ready`; navigation and new windows are denied (external `http(s)` links open in the OS browser);
  - **phone link client** — TCP client to the discovered phone address on port 8787, newline-delimited JSON (`hello`, `measure`, `reading`, `error`, `end`, `ping`), pending map keyed by `requestId`, per-request timeouts (25 s measure, 5 s end), 64 KiB receive-buffer cap, stale-socket guards; remembers the last phone address and accepts a manual address (`linkConnect(host)`);
  - **Wi-Fi / hotspot discovery** — UDP `vincent-discover` probe broadcast to local subnet broadcast addresses on port 8788 (`dgram`); if no phone answers, a bounded 64-worker TCP probe of port 8787 across local /24 subnets (checking the phone `hello`); no `adb`, no USB debugging and no phone settings are involved;
  - **update check** — `checkForUpdate()` reads the latest GitHub release of `benkhodabandeh/vincentdisplay` with `electronNet.request` and returns the tag and page URL to the renderer (covers both `index.html` and mobile); external `http(s)` links from the UI open in the default browser via `openExternal`;
  - **patch window + ramp guard** — before a patch window opens, the current gamma ramp is saved to a unique `session-ramp-*.bin`, set to identity and confirmed by read-back; on refusal no window opens; restore on close/quit with per-display recovery markers (`ramp-guard-<id>.json`) for crash recovery; `powerSaveBlocker` prevents display sleep while patches are shown; explicit display targets never fall back to the primary display;
  - **Windows Color Management** — copies `color-profile.ps1` out of `app.asar` to `%TEMP%\vincent-color` and runs it via PowerShell 5.1 (`-NoProfile -ExecutionPolicy Bypass`), passing ICC bytes as a validated temp file and optional 768×2-byte ramp; returns structured JSON results;
  - **anchor discovery** — copies `display-anchor.ps1` to temp and runs it, parsing EDID/ICC candidates (read-only).
- `preload.cjs` — `contextBridge.exposeInMainWorld('vincent', …)`; exposes typed IPC wrappers plus `onPatch`/`patchReady` for the patch page.
- `color-profile.ps1` (685 lines) — Win32 P/Invoke helper: display lookup by physical centre (strict), ICC install/associate, gamma ramp save/clear/restore with read-back verification, status/restore actions.
- `display-anchor.ps1` (139 lines) — read-only registry/EDID and ICC association enumerator, bounded output.

### 1.4 Android capture app (`android/`)

- `MainActivity.kt` — `Activity` hosting a `WebView` (JS + DOM storage enabled; file/content access disabled; remote debugging enabled only for debuggable builds) loading `https://appassets.androidplatform.net/assets/www/mobile.html` via `WebViewAssetLoader`; injects `VincentNative`; forwards native events to the page; requests `CAMERA` permission; keeps the screen on during a session; opens external links in the system browser.
- `VincentBridge.kt` — `@JavascriptInterface` surface (`info`, `capabilities`, `open`, `close`, `measure`, `previewStart/Stop`, `linkStart/Stop`, `linkStatus`, `requestPermission`, `checkUpdate`, `log`, `logPath`, `logTail`) and `handleLinkLine` for phone-side protocol messages; enforces busy/validation/requestId rules; bridge protocol version 1.3.0; supplies device identity/version to the discovery responder and includes local IPv4 `addresses` in `hello` and `linkStatus`. `checkUpdate()` fetches the latest GitHub release on a worker thread and emits an `update` event to the page.
- `CaptureEngine.kt` (1121 lines) — Camera2 RAW (`RAW_SENSOR`) session, manual exposure/ISO with read-back verification per frame, AWB lock, aberration off, linear tonemap, post-RAW boost 100, stale-result dropping, settle frames, per-patch statistics; optional preview stream on the normal camera mode.
- `FrameStats.kt` (237 lines) — Bayer-aware centre-circle reading area (2×2 quads fully inside circle), trimmed mean, fractional black level, clipping count, noise/std-error, multi-frame aggregation; tested by `FrameStatsTest` (13 tests).
- `LinkServer.kt` — TCP server bound to `0.0.0.0:8787` (Wi-Fi and hotspot interfaces) plus a UDP discovery responder on 8788; newline-delimited JSON request/reply dispatcher, local IPv4 address enumeration (Wi-Fi/hotspot interfaces first), monotonic generation guard so a stopping server cannot clobber a newer one.
- `VincentLog.kt` — bounded file logger under the app's external files dir.
- Build: `android/app/build.gradle.kts` (compileSdk/targetSdk 35, minSdk 29, versionCode 3 / versionName 0.1.0, `isDebuggable = false`, optional release signing from `android/keystore.properties` or `VINCENT_KEYSTORE_*` env vars), `syncWebAssets` Gradle task copies `dist/mobile.html` + `dist/assets/**` into `app/src/main/assets/www` before every build. Gradle wrapper 8.11.1 committed.

### 1.5 Patch page (`src/patch/`)

`patch.html` + `src/patch/main.ts` — a black page that listens for `vincent:patch` via the preload bridge and paints the received sRGB colour (`rgb()` CSS), nothing else. Loaded by the patch window.

---

## 2. Data and control flow

### 2.1 Live Level C calibration

```
Calibration (UI)
  ├─ wifiSetup()  ──► main: UDP discovery (8788) → local subnet TCP probe (8787) → TCP connect → phone hello
  │                     (or linkConnect(host) for the phone address shown in the app)
  ├─ linkConnect() ─► main: TCP connect to the found/remembered phone address
  ├─ patchOpen(displayId) ─► main: ramp guard (save + identity + read-back)
  │                              └─► patch window (patch.html)
  ├─ runLiveSession(core/live.ts):
  │     for each of 40 patches:
  │        patchSet({r,g,b}) ─► main ─► patch window
  │        linkMeasure({type:'measure', patchId, requestId, …})
  │          ─► main (pending requestId, 25 s timeout)
  │          ─► phone LinkServer ─► VincentBridge ─► CaptureEngine (RAW, locked exposure/ISO)
  │          ◄─ reading/error (echo requestId, patchId, mean, noise, clip flags, iso, ccc)
  │        validate reply; adapt exposure; accumulate
  ├─ core/live.ts: black-subtracted gray tone, channel ramps, full-drive additivity gate
  ├─ patchClose() ─► main restores saved ramp, closes window
  └─ SessionResult ─► persistReport(localStorage) ─► ResultsView / ProfilePanel
```

### 2.2 Live Level B colour estimate

```
ColourMeasure (UI)
  ├─ getDisplayAnchor() ─► main ─► display-anchor.ps1 ─► EDID + candidate ICC profiles
  ├─ colour-session.ts: 10 patches × 2 passes through the same patch/link/measure path
  ├─ camera-colour.ts: fit 3×3 camera→XYZ on anchor/held-out patches, check gates
  └─ ColourReport (vincent.colour/1) ─► persistColourReport ─► ColourReportView / reports
```

### 2.3 Profile export and Windows application

```
ProfilePanel (UI)
  ├─ buildLevelCProfile(result)  ← re-checks additivity gate independently
  ├─ Export ICC (.icc) / Export 1D LUT (.cube 4096)
  ├─ colorSet({iccBase64, rampBase64, displayId, profileName})
  │     ─► main: validate ICC header, write temp files in %TEMP%\vincent-color
  │     ─► color-profile.ps1 -Action set: install ICC, associate display, set default,
  │        apply 16-bit vcgt ramp (only if profile became default), verify ramp read-back
  └─ colorRestore({targetProfile, displayId}) ─► helper -Action restore
```

### 2.4 Android app internal flow

```
mobile.html (LiveApp) ── window.VincentNative.method(...) ──► VincentBridge ──► CaptureEngine
        ▲                                                          │                 │
        └──── window.__vincentNativeEvent(json) ◄── MainActivity ──┴── LinkServer ◄──┘
                                                     (evaluateJavascript on UI thread)
```

Live tabs: **Meter** (placement, open/close camera, start/stop link, camera preview, preflight/capture), **Checks** (dark-frame noise, RAW checks, log tail), **Device** (capabilities, camera details, placement), **Settings** (installed version, GitHub update check, repository link, credit and privacy note). A plain browser preview of `mobile.html` renders `SimApp` (simulator only).

---

## 3. Protocol and persistence

### 3.1 Phone link protocol (newline-delimited JSON, TCP 8787)

| Direction | Type | Key fields | Notes |
|---|---|---|---|
| phone → PC | `hello` | `device`, `bridgeVersion`, `addresses`, `capabilities` | sent on connect |
| PC → phone (UDP 8788) | `vincent-discover` | `v` | broadcast probe; phone replies with `vincent-phone` (`port`, `device`, `bridgeVersion`, `sdk`, `addresses`) |
| PC → phone | `measure` | `patchId`, `requestId`, `label`, `signal[3]`, `exposureMs`, `frames`, `index`, `total` | one outstanding attempt per `requestId` (retry uses a new `requestId`) |
| phone → PC | `reading` | `requestId`, `patchId`, `mean[3]`, `stdErrorPct`, `noisePct`, `whiteClipPct`, `flags`, `iso`, `colorCorrection`, … | accepted only if `requestId` and `patchId` match the pending attempt |
| phone → PC | `error` | `requestId`, `patchId`, `code`, `message` | `BUSY`, `BAD_*`, `CLOSED`, … |
| PC → phone | `end` | `requestId` | closes a run; phone replies `end` echoing `requestId` |

PC accepts bridge major version 1.x. Limits: 64 KiB receive buffer, 25 s measure timeout, 5 s end timeout, 6 s connect timeout, 1.8 s UDP discovery wait, 2.8 s local-subnet scan budget.

### 3.2 Persistence and files

| Data | Location | Retention |
|---|---|---|
| Desktop reports / colour estimates / anchors / prefs | `localStorage` keys `vincent.reports.v1`, `vincent.colourReports.v1`, `vincent.anchors.v1`, `vincent.prefs.v1` (`pace`, `onboarded`) | newest 15 reports and 15 colour estimates; anchors unbounded; user-clearable in Settings; `onboarded` suppresses the first-launch tutorial once completed or skipped |
| Desktop log | `%APPDATA%\Vincent Display\logs\vincent.log` | rotated to `vincent.prev.log` at 2 MB |
| Ramp recovery | `%APPDATA%\Vincent Display\ramp-guard-<displayId>.json` + `%TEMP%\vincent-color\session-ramp-*.bin` | removed after verified restore |
| Windows helper scripts | `%TEMP%\vincent-color\color-profile.ps1`, `display-anchor.ps1` | overwritten on each run |
| Android log | `/sdcard/Android/data/com.benkhodabandeh.vincent/files/logs/vincent.log` | bounded tail |
| Android web UI | APK assets `www/mobile.html` + `assets/**` | generated from `dist/` by Gradle |

---

## 4. Key dependencies and integration points

| Dependency / integration | Where | Risk / note |
|---|---|---|
| Electron 37 + Chromium | desktop shell | sandboxed renderers, context isolation; unsigned binary |
| PowerShell 5.1 + Win32 P/Invoke (`mscms`, `gdi32`, `user32`, registry) | `electron/*.ps1` | Windows-only; scripts run with ExecutionPolicy Bypass from temp; no admin required for per-user ICC/ramp |
| Local network discovery (`dgram` UDP 8788, TCP 8787) | `setupWifiLink()` in `electron/main.cjs`, `LinkServer.kt` | no external binary; phone listens on all interfaces so the PC reaches it over Wi-Fi or a phone hotspot; unauthenticated plain JSON, so use only a trusted network or your own hotspot |
| Camera2 `RAW_SENSOR` + `MANUAL_SENSOR` | `CaptureEngine.kt` | phone must expose both; UI refuses unsupported cameras |
| Android WebView + `androidx.webkit` AssetLoader | `MainActivity.kt` | page served on `https://appassets.androidplatform.net`; no cleartext HTTP |
| React 19 / Vite 6 / TypeScript 5.9 / Vitest 3 | UI + core | build-time only; no runtime network |
| Fonts via `@fontsource*` (Inter, JetBrains Mono, Instrument Serif) | bundled `dist/assets/*.woff2` | SIL OFL 1.1; `LICENSE` and `THIRD_PARTY_NOTICES.md` are copied into the packaged exe resources |

---

## 5. Architectural strengths and weaknesses

**Strengths**

- Pure, tested core keeps measurement logic portable and reviewable; live and simulated Level C share semantics (additivity, black subtraction, notes/warnings).
- Explicit trust levels and explicit failure paths (ramp guard, missing display, unsupported camera, stale replies).
- Electron renderers are sandboxed; preload exposes a narrow API; privileged IPC is now main-window-only.
- No network services beyond local phone discovery (UDP discovery + LAN TCP phone link); no telemetry.

**Weaknesses / backlog**

- Very large single files (`electron/main.cjs`, `CaptureEngine.kt`, `src/core/session.ts`) mix several concerns; splitting link client / ramp guard / Windows helper / capture session would improve reviewability.
- No JSON-schema validation library on either end of the link (manual checks only) and no protocol version negotiation beyond bridge version.
- No lint/format gate and no coverage reporting. CI runs typecheck, unit tests, the web build and the Android JVM tests.
- Built pages carry a Content-Security-Policy meta tag; Electron does not send a CSP response header, and `style-src` still allows inline styles.
- UI state and persistence are untested by automated tests (no DOM test harness).
