<div align="center">
  <img src="docs/images/banner.png" alt="Vincent Display — phone-based display calibration and tone diagnostics for Windows" width="100%" />
</div>

<h1 align="center">Vincent Display</h1>

<p align="center">
  Turn a RAW-capable Android phone into a careful light meter.<br />
  Measure display tone, channel balance and colour on Windows — then export an ICC profile, a vcgt gamma ramp or a 1D <code>.cube</code> LUT.
</p>

<p align="center">
  <a href="https://github.com/benkhodabandeh/vincentdisplay/actions/workflows/ci.yml"><img src="https://github.com/benkhodabandeh/vincentdisplay/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/benkhodabandeh/vincentdisplay/releases"><img src="https://img.shields.io/badge/version-0.1.0-e6c48a" alt="Version 0.1.0" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20Android-93b8f5" alt="Windows and Android" />
  <img src="https://img.shields.io/badge/telemetry-none-6fd6a4" alt="No telemetry" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-proprietary%20%C2%B7%20all%20rights%20reserved-b6b4ae" alt="Proprietary licence" /></a>
</p>

---

Vincent Display is a two-part tool for people who care how their screen looks:

- **Windows desktop app (Electron + TypeScript)** — shows full-screen patches on the display under test, drives the measurement over Wi-Fi or a phone hotspot, solves the numbers, saves reports, and installs or exports a correction profile.
- **Android capture app (Kotlin + Camera2 RAW)** — uses the phone camera as a relative light meter with manual exposure, fixed white balance and RAW frames. It never uploads anything.

The app is deliberately honest about what it can claim. It is **not a colorimeter**. Each result carries a trust level, and the UI says plainly what that level may and may not claim.

## A look inside

| Guided calibration · before / after preview | Guided calibration · result |
|---|---|
| <img src="docs/images/desktop-format.png" alt="Windows desktop app: guided calibration Format step with before/after sample preview" width="100%" /> | <img src="docs/images/desktop-result.png" alt="Windows desktop app: Calibration saved result with measured gamma, tone deviation, white point and channel balance" width="100%" /> |

<p align="center"><em>Windows desktop app (production build), populated with demonstration data — the guided calibration measures tone and colour, then previews the correction before it is applied in Windows.</em></p>

| Android capture app · Meter | Android capture app · Settings |
|---|---|
| <img src="docs/images/phone-meter.png" alt="Android capture app: live meter tab with PC link and phone placement" width="260" /> | <img src="docs/images/phone.png" alt="Android capture app: Settings tab with updates, version and privacy note" width="260" /> |

<details>
<summary><strong>More screenshots</strong> — setup, measurement, hardware and the other Android tabs</summary>

<br />

| Guided setup · display anchor | Measuring · tone and colour |
|---|---|
| <img src="docs/images/desktop-setup.png" alt="Guided calibration step 1: display selection with factory ICC profile and EDID anchor" width="100%" /> | <img src="docs/images/desktop-measure.png" alt="Live measurement in progress with patch, exposure and session log" width="100%" /> |

| Displays &amp; phone | Settings |
|---|---|
| <img src="docs/images/desktop-displays.png" alt="Displays and phone page showing the live display and the connected phone's RAW capabilities" width="100%" /> | <img src="docs/images/desktop-settings.png" alt="Windows desktop app settings, updates and local data" width="100%" /> |

<p align="center"><em>Android capture app (production build): Checks and Device tabs.</em></p>

<p align="center">
  <img src="docs/images/phone-checks.png" alt="Android capture app: Checks tab" width="200" />
  &nbsp;
  <img src="docs/images/phone-device.png" alt="Android capture app: Device capability report" width="200" />
</p>

</details>

## Highlights

- **Two live modes, one pipeline** — a tone diagnostic (Level C) and a camera + factory-profile colour estimate (Level B); Level A / HDR targets are refused in live sessions instead of faking a result.
- **Real RAW capture** — Camera2 `RAW_SENSOR` frames with manual exposure and read-back checks; a phone without RAW and manual control is rejected before a reading is taken.
- **Solver, not guesswork** — black-subtracted gray tone curve, per-channel curves only when the full-drive additivity gate passes (≤ 2 %), and a camera-to-factory-ICC anchor for colour estimates with held-out patch validation.
- **Useful exports** — ICC v2.1 display profile with 16-bit `vcgt` calibration curves, a 1536-entry 1D `.cube` LUT, and JSON reports with history.
- **One-press Windows install** — sets the profile as the display default in Windows Color Management, loads the gamma ramp, confirms it by read-back, and restores the previous profile on request. A ramp guard saves the old ramp during a live session and recovers it after a crash.
- **No cable, no phone settings** — keep the phone and PC on the same Wi-Fi network, or join the PC to the phone's mobile hotspot. The PC finds the phone automatically (UDP discovery on 8788, with a local subnet probe as fallback) or connects to the address shown in the phone app. Nothing to enable in Android settings, no USB debugging, no `adb`.
- **Easy for anyone** — a five-slide first-launch tour, an animated phone-placement guide and plain-language steps throughout the desktop and Android apps.
- **Small, careful bridge** — the phone and PC talk newline-delimited JSON over TCP 8787 on the local network, with bounded buffers and stale-socket guards.
- **Quiet by design** — no account, no telemetry, no analytics, no network upload. Only the manual "Check for updates" button contacts GitHub for the latest release tag.
- **Built-in simulator** — a deterministic browser preview with virtual displays, camera and anchors runs the same solver and gates, so the whole UI can be explored without hardware.

## How it works

```mermaid
flowchart LR
  A["Android phone<br/>Camera2 RAW · manual exposure"] -- "Wi-Fi / phone hotspot · TCP 8787" --> B["Windows desktop app<br/>Electron"]
  B -- "patch colour" --> C["Full-screen patch window<br/>on the display under test"]
  C -- "light" --> A
  B --> D["Solver<br/>tone · channel balance · colour estimate"]
  D --> E["JSON report"]
  D --> F["ICC profile + 16-bit vcgt"]
  D --> G["1D .cube LUT"]
  F --> H["Windows Color Management"]
```

## Trust levels

| Level | Mode | What it may claim | What it may not claim |
|---|---|---|---|
| **A** | Reference-anchored | Absolute white point, luminance, gamut and ΔE against a reference instrument | Not available in live sessions — needs a reference measurement for the exact phone, lens, display and mode |
| **B** | Camera + factory-profile estimate | White point, CCT, primaries, gamut coverage and grey neutrality as an **estimate with uncertainty**, checked on held-out patches | Not a colorimeter measurement; drift since the factory profile cannot be separated from error |
| **C** | Unanchored · diagnostic | Relative tone curve, and per-channel balance only when the additivity check passes; exported tone profile | No ΔE, nits, white point or gamut claims |

The whole measurement chain, equations and assumptions are documented in [`docs/measurement-validation.md`](docs/measurement-validation.md).

## Quick start

**Requirements:** Node.js ≥ 20 (tested on 22.23.1), npm, Windows 10/11 x64. Android builds need JDK 17+ and Android SDK platform 35 / build-tools 35.

```powershell
npm ci                 # install exact lockfile dependencies
npm run check          # typecheck + 166 unit tests + production web build
npm run dev            # browser preview (simulator only) at http://127.0.0.1:5173
npm run desktop        # run Electron against the built dist/
npm run dist:win       # build + package release/Vincent-Display-0.1.0-portable.exe
```

**Android** (from `android/`):

```powershell
npm run build --prefix ..      # refresh dist/ so Gradle can sync mobile assets
.\gradlew.bat testDebugUnitTest   # 13 JVM tests
.\gradlew.bat assembleRelease     # signed release APK when signing is configured
```

Release signing is read from gitignored `android/keystore.properties` or the environment variables `VINCENT_KEYSTORE_FILE`, `VINCENT_KEYSTORE_PASSWORD`, `VINCENT_KEY_ALIAS`, `VINCENT_KEY_PASSWORD`. The phone and PC connect over Wi-Fi or a phone hotspot; `adb` and USB debugging are not required.

Full contributor instructions, release steps and troubleshooting: [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md).

## Downloads

Builds are attached to [GitHub Releases](https://github.com/benkhodabandeh/vincentdisplay/releases). Release notes always state the signing state and the known limits of the build.

> [!WARNING]
> The Windows portable executable is **unsigned** — Windows SmartScreen will warn on first launch. The Android APK is signed with the project's own key. Read [`docs/tested-hardware.md`](docs/tested-hardware.md) and [`SECURITY.md`](SECURITY.md) before you rely on a binary.

## Project layout

```
src/core/      Pure measurement, colour science, profile/ICC/LUT, live protocol logic (+ tests)
src/ui/        Desktop and browser-preview React UI
src/mobile/    Android WebView UI (live app + browser simulator)
src/patch/     Full-screen patch page for the display under test
src/assets/    Embedded sample photo for the before/after profile preview
electron/      Electron main/preload, PowerShell colour and anchor helpers
android/       Android project (Kotlin source, Gradle wrapper, web assets synced from dist/)
docs/          Architecture, measurement validation, tested hardware, contributing guide and screenshots
```

`dist/`, `release/`, `android/app/src/main/assets/www/`, `android/keystore*` and `android/local.properties` are local build artefacts and ignored by Git.

## Documentation

| Document | Purpose |
|---|---|
| [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) | Setup, build, tests, signing, live test workflow and where to change what |
| [`docs/architecture.md`](docs/architecture.md) | Modules, data flow, phone link protocol, platform integration |
| [`docs/measurement-validation.md`](docs/measurement-validation.md) | Measurement chain, equations, trust levels, assumptions and limits |
| [`docs/tested-hardware.md`](docs/tested-hardware.md) | The tested setup, requirements and untested areas |
| [`CHANGELOG.md`](CHANGELOG.md) · [`SECURITY.md`](SECURITY.md) · [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) | Release notes, security and privacy policy, third-party notices |

## Honest status

- **Validated on one phone and one display** (Pixel 7a + ASUS OLED). Other RAW-capable phones and displays may behave differently.
- **No reference-instrument validation.** Absolute colour claims require a colorimeter or spectroradiometer; this project has none.
- **Not certified, no auto-update** — update checks only tell you when a newer release exists.
- **Binary gates remain open**: Windows code signing, multi-device/display testing and keystore backup.

These limits are shown inside the app, in reports and in exported ICC profile text.

## Data and privacy

Everything stays on the PC and the phone. Reports, preferences and anchors live in browser `localStorage`; logs live in `%APPDATA%\Vincent Display\logs\vincent.log` and `/sdcard/Android/data/com.benkhodabandeh.vincent/files/logs/vincent.log`. Display settings change only when you press **Set in Windows Color Management** in the guided calibration's Apply step. See [`SECURITY.md`](SECURITY.md) for the trust boundaries and data handling.

## Credits

Built by **Benyamin Khodabandeh**.

Third-party components (React, Electron, Chromium/Node, AndroidX/Kotlin, fonts under SIL OFL 1.1) remain under their own licences — see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## License

Proprietary software — all rights reserved by Benyamin Khodabandeh. See [`LICENSE`](LICENSE). `package.json` is marked `"license": "UNLICENSED"` and `"private": true`; no open-source licence is granted.
