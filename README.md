# Vincent Display

Phone-based display calibration and tone diagnostics for Windows.

Developed by **Benyamin Khodabandeh** under the **Greeni™ AI** team.

A RAW-capable Android phone is used as a careful relative light meter. The Windows desktop app shows full-screen patches on the display under test, drives the measurement over a USB link (`adb forward`), solves the result, and can export an ICC profile / 1D `.cube` LUT or install a profile in Windows Color Management.

> **Release status: source is public; binary distribution still has open gates.**
> The product is a diagnostic tool validated on one phone and one display (Pixel
> 7a + ASUS OLED). The Android release APK is signed with a new production key
> whose keystore is kept local and gitignored. The Windows portable executable
> is unsigned. No reference-instrument validation or broad device testing
> exists. Read
> [`docs/production-readiness-report.md`](docs/production-readiness-report.md)
> and [`docs/release-checklist.md`](docs/release-checklist.md) before
> distributing binaries.

## What it measures — and what it does not

| Mode | What it is | What it may claim | What it may not claim |
|---|---|---|---|
| **Level C · live calibration session** | Unanchored tone diagnostic: black-subtracted gray tone curve plus per-channel ramps; a profile is exported from the measured curves | Relative tone; per-channel curves only when full-drive additivity passes (≤ 2 %); profile export (ICC v2.1 + 16-bit `vcgt`, 1D `.cube`) | No ΔE, cd/m², white point, gamut, or absolute colour |
| **Level B · live colour estimate** | Fits the phone camera to the display's factory ICC/EDID anchor, checks held-out patches and repeatability | White point, CCT, primaries, gamut coverage and grey neutrality as a **camera + factory-profile estimate**, with error and warnings | Not a colorimeter measurement; display drift since the factory profile cannot be separated from real error |
| **Level A / HDR** | Not in the live build | — | Refused in live sessions |
| **Browser preview** | Deterministic simulator (virtual displays, camera, anchors, Levels A/B/C) | UI and pipeline demonstration | Nothing about real hardware |

The engine is not a colorimeter. Absolute calibration requires a reference
instrument, which this project does not have. Details and evidence:
[`docs/measurement-validation.md`](docs/measurement-validation.md).

## Technology stack

| Layer | Technology |
|---|---|
| Shared core / UI | TypeScript 5.9, React 19, Vite 6, Vitest 3 (pure core maths + tests in `src/core/`) |
| Windows desktop | Electron 37 (`electron/main.cjs`, `preload.cjs`), electron-builder 26 (portable x64), PowerShell 5.1 helpers for Windows Color Management and EDID/ICC discovery |
| Android capture app | Kotlin 2.1, Android Gradle Plugin 8.7.3, compileSdk/targetSdk 35, minSdk 29, Camera2 RAW, WebView + `WebViewAssetLoader`, JUnit 4 |
| Phone ↔ PC link | Newline-delimited JSON over TCP `127.0.0.1:8787`, forwarded by `adb forward tcp:8787 tcp:8787`; bridge protocol 1.2.0 |

## Repository layout

```
src/core/      Pure measurement, colour science, profile/ICC/LUT, live protocol logic (+ tests)
src/ui/        Desktop and browser-preview React UI
src/mobile/    Android WebView UI (live app + browser simulator)
src/patch/     Full-screen patch page for the display under test
electron/      Electron main/preload, PowerShell colour and anchor helpers
android/       Android project (Kotlin source, Gradle wrapper, web assets synced from dist/)
docs/          Audit, architecture, validation, matrices, security, licensing, remediation, checklist
build/         electron-builder resources (icon)
```

`dist/`, `release/`, `android/app/src/main/assets/www/`, `android/keystore*`,
and `android/local.properties` are local/generated artefacts and are ignored by
`.gitignore`.

## Quick start

Requirements: Node.js ≥ 20 (tested on 22.23.1), npm, Windows 10/11 x64.
Android builds additionally need JDK 17+ and Android SDK platform 35 / build-tools 35.

```powershell
npm ci                                   # install exact lockfile dependencies
npm run check                            # typecheck + unit tests + production web build
npm run dev                              # browser preview at http://127.0.0.1:5173 (simulator only)
npm run desktop                          # run Electron against the built dist/ (after npm run build)
npm run desktop:dev                      # Electron with Vite dev server (run npm run dev first)
npm run dist:win                         # build + package release/Vincent-Display-<version>-portable.exe
```

Android (from `android/`):

```powershell
npm run build --prefix ..                 # refresh dist/ so Gradle can sync mobile assets
.\gradlew.bat testDebugUnitTest           # 13 JVM tests (first run downloads Gradle 8.11.1)
.\gradlew.bat assembleDebug               # debug APK
.\gradlew.bat assembleRelease             # release APK (signed only if signing is configured)
```

If `gradlew.bat` cannot download Gradle 8.11.1 (corporate proxy/SSL), install
Gradle 8.11.1 manually and run `gradle` with the same tasks instead.

Signing credentials are read from `android/keystore.properties` (gitignored)
or environment variables `VINCENT_KEYSTORE_FILE`, `VINCENT_KEYSTORE_PASSWORD`,
`VINCENT_KEY_ALIAS`, `VINCENT_KEY_PASSWORD`. Without them, release builds are
unsigned. `adb` is not required to build; the desktop app looks for it via
`VINCENT_ADB`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `%LOCALAPPDATA%\Android\Sdk`
or `PATH`.

Full contributor instructions, release steps and troubleshooting:
[`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md).

## Documentation

| Document | Purpose |
|---|---|
| [`docs/production-readiness-report.md`](docs/production-readiness-report.md) | Verdict, weighted scorecard, findings, evidence |
| [`docs/audit-2026-12-30.md`](docs/audit-2026-12-30.md) | Measurement and calibration audit, real-device Level B results |
| [`docs/measurement-validation.md`](docs/measurement-validation.md) | Measurement chain, equations, assumptions, limits |
| [`docs/architecture.md`](docs/architecture.md) | Modules, data flow, platform integration |
| [`docs/compatibility-matrix.md`](docs/compatibility-matrix.md) | Tested hardware/OS and known limits |
| [`docs/feature-control-matrix.md`](docs/feature-control-matrix.md) | Screen/control inventory and verification status |
| [`docs/security-privacy-review.md`](docs/security-privacy-review.md) | Threat model, data handling, findings |
| [`docs/licensing-inventory.md`](docs/licensing-inventory.md) | Dependencies, fonts, assets, provenance questions |
| [`docs/remediation-log.md`](docs/remediation-log.md) | Work items, changes, tests, evidence |
| [`docs/release-checklist.md`](docs/release-checklist.md) | Release gates and commands |
| [`docs/vincent-display-brief.md`](docs/vincent-display-brief.md) | Product brief and open problems (background) |
| [`CHANGELOG.md`](CHANGELOG.md) | Release notes and known limitations |
| [`SECURITY.md`](SECURITY.md) | Security reporting and trust boundaries |
| [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) | Third-party licences bundled with the product |

## Data and privacy

Everything stays on the PC and the phone. There is no account, telemetry,
analytics or network upload. Reports, preferences and anchors live in browser
`localStorage`; logs live in `%APPDATA%\Vincent Display\logs\vincent.log` and
`/sdcard/Android/data/com.benkhodabandeh.vincent/files/logs/vincent.log`.
The app does not modify display settings unless you explicitly press
**Set in Windows Color Management** in a report's Profile tab; the gamma ramp
is temporarily reset to identity during a live session and restored afterwards
(with crash recovery on the next start).

See [`docs/security-privacy-review.md`](docs/security-privacy-review.md).

## CI

GitHub Actions runs on every push to `main` and on pull requests
(`.github/workflows/ci.yml`): `npm run check` (typecheck, 166 tests, production
build), syntax checks for the Electron and PowerShell files, and the Android
JVM unit tests.

## License and provenance

This is proprietary software: all rights reserved by Benyamin Khodabandeh
(Greeni™ AI). See [`LICENSE`](LICENSE). `package.json` is marked
`"license": "UNLICENSED"` and `"private": true`. No open-source licence is
granted. Third-party components (React, Electron, fonts under SIL OFL 1.1, …)
remain under their own licences — see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
and [`docs/licensing-inventory.md`](docs/licensing-inventory.md).
