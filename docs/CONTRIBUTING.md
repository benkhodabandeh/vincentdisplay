# Contributing and Build Guide

**Product:** Vincent Display 1.0.0 — developed by Benyamin Khodabandeh under the Greeni™ AI team.
**Last updated:** 31 December 2026 (GitHub-ready pass)

> The repository is now a Git repository (`main` branch) with CI in
> `.github/workflows/ci.yml`, a proprietary `LICENSE` and
> `THIRD_PARTY_NOTICES.md`. Statements below that say “not a Git repository”
> or “no CI workflow” describe the earlier audit passes and are kept as history.

This guide explains how to set up, build, test and manually exercise the project. Read the [production readiness report](production-readiness-report.md) and [measurement validation](measurement-validation.md) first: the project is **not ready for public release** and several operations (display calibration, signing, hardware tests) are deliberately restricted.

---

## 1. Ground rules

1. **Preserve honesty.** Level C is an unanchored diagnostic. Level B is a camera + factory-profile estimate. Never add wording or UI that presents either as a colorimeter/certified measurement. Level A and HDR live paths are not implemented; keep them refused.
2. **Do not replace measured results with simulated ones.** The browser preview runs on virtual hardware and must remain clearly labelled. Tests may use deterministic fixtures, but real-device evidence must state its hardware and build.
3. **Do not commit or publish secrets or third-party material.** Never commit `android/keystore.properties`, `*.jks`, `android/local.properties`, `reverse/`, `.cloud-attachments/` or `.freebuff/`. Do not publish `(removed)/reference-material/` or the `(removed)` notes without owner/legal clearance.
4. **Do not loosen a safety gate to make a test pass.** Additivity ≤ 2 %, clipped-reading rejection, requestId matching, strict display targeting and ramp read-back are safety/honesty invariants.
5. **Do not change OS/display settings or delete user data during tests** unless that is the explicit manual test you have been authorised to run. Live gamma-ramp manipulation must be performed consciously on the chosen display.
6. **Evidence over assertion.** Record the command and result; distinguish Verified / Partially verified / Not verified / Not applicable / Blocked.
7. **Small, reversible changes.** The workspace is not a Git repository at the time of writing; back up or initialise version control under owner control before large edits.

---

## 2. Requirements

### Desktop / core

| Tool | Requirement | Tested here |
|---|---|---|
| OS | Windows 10/11 x64 | Windows 11 build 10.0.28000 x64 |
| Node.js | ≥ 20 (`package.json` engines) | 22.23.1 |
| npm | Included with Node | 12.0.2 |
| PowerShell | Windows PowerShell 5.1 for helper scripts | Present |
| Android SDK platform-tools (`adb`) | Only for live phone sessions; not needed to build | Present under SDK dir, not on PATH |

### Android build

| Tool | Requirement | Tested here |
|---|---|---|
| JDK | 17+ (Temurin 21 used) | Temurin 21 |
| Android SDK | Platform 35, Build-Tools 35.0.0 | Default per-user SDK location (`%LOCALAPPDATA%\Android\Sdk`) |
| Gradle | Wrapper 8.11.1 (or compatible local Gradle 8.11.1) | Local Gradle 8.11.1 binary; wrapper bootstrap failed in this environment |

Set the Android SDK location either in `android/local.properties` (gitignored):

```properties
sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk
```

or via `ANDROID_HOME` / `ANDROID_SDK_ROOT`.

`adb` discovery in the desktop app checks `VINCENT_ADB`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `%LOCALAPPDATA%\Android\Sdk`, then `PATH`.

---

## 3. Install and run

From the repository root:

```powershell
npm ci                 # exact dependencies from package-lock.json
npm run check          # typecheck + 166 Vitest tests + production build
```

### Common scripts

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server at `http://127.0.0.1:5173` (browser **simulator** preview; no hardware) |
| `npm run build` | `tsc --noEmit && vite build` → `dist/` |
| `npm run typecheck` | Strict TypeScript check, no emit |
| `npm run test` | `vitest run` (6 test files, 166 tests) |
| `npm run check` | typecheck, tests, build in sequence |
| `npm run preview` | Vite preview server of `dist/` |
| `npm run desktop` | Start Electron against built `dist/` (`electron .`); run `npm run build` first |
| `npm run desktop:dev` | Electron pointing at `VINCENT_DEV_URL=http://127.0.0.1:5173`; start `npm run dev` first |
| `npm run dist:win` | Build + electron-builder portable Windows x64 exe into `release/` |

There is **no lint script**, no coverage threshold and no CI workflow yet. TypeScript is strict with `noUnusedLocals`/`noUnusedParameters`; keep it clean.

The Vite build injects `__APP_VERSION__` from `package.json` `"version"` (used by desktop and mobile UI). Keep `package.json` version, Android `versionName`, and release notes aligned.

### What runs where

- `npm run dev` / `npm run preview` in a browser → `src/ui` preview shell and `mobile.html` simulator; **no** real anchor, camera or Windows integration.
- `npm run desktop` / packaged exe → Electron with `window.vincent.live = true`, real display enumeration, patch window, link client, PowerShell helpers.
- Android APK → `main.tsx` picks `LiveApp` when `window.VincentNative` exists; a plain browser shows `SimApp`.

---

## 4. Android build and tests

The Android project lives in `android/`. Its Gradle `syncWebAssets` task copies `dist/mobile.html` and `dist/assets/**` into `android/app/src/main/assets/www/` before build tasks, so **build the web app first**.

```powershell
# from repository root
npm run build

# from android/ (or use -p android from root)
cd android
.\gradlew.bat testDebugUnitTest --console=plain
.\gradlew.bat assembleDebug --console=plain
.\gradlew.bat assembleRelease --console=plain
```

- Wrapper: `android/gradlew`, `android/gradlew.bat`, `android/gradle/wrapper/gradle-wrapper.jar` and `.properties` pin Gradle 8.11.1. The first wrapper run downloads `gradle-8.11.1-bin.zip` from `services.gradle.org`; this failed with an SSL/stream error in the build environment used for this pass. If that happens, use a locally installed Gradle 8.11.1:
  `gradle -p android testDebugUnitTest --console=plain` (equivalent tasks).
- `testDebugUnitTest` runs `FrameStatsTest` (13 JVM tests). There are **no instrumentation or UI tests** yet.
- Release build runs `lintVitalRelease`; newer AGP may need to download `com.android.tools.lint:lint-gradle:31.7.3` on first online build (not available offline).

### Release signing configuration

`android/app/build.gradle.kts` reads:

- `android/keystore.properties` (gitignored), keys: `storeFile`, `storePassword`, `keyAlias`, `keyPassword`; `storeFile` is resolved relative to `android/`; or
- environment variables: `VINCENT_KEYSTORE_FILE`, `VINCENT_KEYSTORE_PASSWORD`, `VINCENT_KEY_ALIAS`, `VINCENT_KEY_PASSWORD`.

If no configuration exists, Gradle warns and produces an **unsigned** release APK. Never put credentials in `build.gradle.kts` or any tracked file.

**Do not use the existing local keystore for public releases.** The key material predates this pass and must be treated as compromised; rotate it with owner approval, then remove the old `keystore.properties` and keystore under a controlled process. Release build settings: `isDebuggable = false`, versionCode 2, versionName 1.0.0, minify off.

Verify a built APK:

```powershell
$bt = "$env:LOCALAPPDATA\Android\Sdk\build-tools\35.0.0"
& "$bt\aapt2.exe" dump xmltree android\app\build\outputs\apk\release\app-release.apk --file AndroidManifest.xml |
  Select-String 'debuggable|versionName|versionCode|uses-permission' -Context 0,1
& "$bt\apksigner.bat" verify --print-certs android\app\build\outputs\apk\release\app-release.apk
```

Expected for a good release build: no `debuggable` attribute (i.e. false), version 1.0.0/code 2, only CAMERA + INTERNET permissions, and `apksigner verify` succeeds.

---

## 5. Desktop packaging

```powershell
npm run dist:win
```

This runs `npm run build` then `electron-builder --win portable --x64`, writing `release/Vincent-Display-1.0.0-portable.exe` (and `builder-debug.yml`). The artifact is **unsigned** unless a Windows code-signing certificate is configured in the build environment; the electron-builder log will say signing is skipped. Portable exe launches were smoke-tested for boot only — run a real hardware pass before claiming a release is validated.

Smoke-launch safely (from an elevated or normal shell; kills only the processes it started):

```powershell
$p = Start-Process -FilePath (Resolve-Path 'release\Vincent-Display-1.0.0-portable.exe') -PassThru
Start-Sleep -Seconds 12
Get-Content "$env:APPDATA\Vincent Display\logs\vincent.log" -Tail 20
& taskkill /PID $p.Id /T /F
# also stop any leftover "Vincent Display" child processes if present
```

---

## 6. Manual live-test workflow (phone + PC)

Used only when you have a RAW-capable Android phone, USB debugging and a display you are authorised to test.

1. Build the web assets (`npm run build`) and Android APK (`assembleDebug` or `assembleRelease`); install it on the phone (`adb install -r <apk>`). Grant camera permission.
2. On the phone, open the app → **Meter**; keep the app open. Tap **Start link** if needed (listens on `127.0.0.1:8787`).
3. On the PC: `adb devices` should list the phone as `device`. The desktop app can run `adb forward tcp:8787 tcp:8787` via **Set up USB link**; manually that is:
   `adb forward tcp:8787 tcp:8787`.
4. Start the desktop app (`npm run desktop`, or the packaged exe). On **Overview**, use **Set up USB link**; check device/camera/bridge info.
5. **Level C:** Calibrate → choose display under test (not your primary by accident) → choose SDR target → confirm placement → start. The patch window fills the target display; Windows gamma ramp is saved/set to identity with read-back; do not move the phone or room lighting. Watch for ramp-guard refusal or gate warnings.
6. **Level B:** Colour → choose display → read anchor (factory ICC/EDID) → confirm placement → **Start colour measurement** (10 patches × 2 passes). Read the trust gates, warnings and “estimate, not colorimeter” notice.
7. **Profile (Level C only):** Results/Reports → Profile → export ICC / `.cube`, or **Set in Windows Color Management**. Use **Restore** to return to the previous default profile.
8. After testing, disconnect/close the apps. Confirm the gamma ramp was restored (the app logs ramp restore; if the app crashed, the next start should recover `ramp-guard-<id>.json`). Do not leave the test display stuck on an identity ramp.

Test on a spare/secondary display where possible; the app intentionally refuses to fall back to the primary display if an explicit target is missing.

### Troubleshooting

| Symptom | Likely cause / action |
|---|---|
| `adb` not found | Install Android platform-tools; set `VINCENT_ADB` or put `adb` on `PATH`; SDK default discovery is `%LOCALAPPDATA%\Android\Sdk`. |
| Phone shows `unauthorized` / `offline` | Unlock phone, accept USB debugging prompt, switch USB mode to File transfer, replug. |
| Link reports connection refused/timeout | Keep Vincent app open on phone; tap **Start link**; re-run **Set up USB link**; check another process is not using port 8787. |
| “This camera cannot take meter readings” | Phone lacks RAW_SENSOR/MANUAL_SENSOR or Camera2 exposes none; use a supported RAW-capable phone. |
| Ramp-guard refusal | Windows/GDI refused identity ramp or read-back; close other colour tools (f.lux, Night Light, vendor utilities, HDR/ACM), retry; session is intentionally refused. |
| Release APK unsigned | No `keystore.properties` / env vars found; configure signing (new rotated key for public releases). |
| Gradle wrapper download fails | Network/proxy/SSL blocking `services.gradle.org`; use local Gradle 8.11.1 or pre-populate `~/.gradle/wrapper/dists`. |
| `lintVitalRelease` cannot resolve `lint-gradle` offline | Run once online or pre-cache dependencies; build was verified online in this environment. |
| No display anchor for Colour | Display has no usable EDID/ICC; app may fall back to nominal EDID primaries with warning, or refuse if none. App-generated/tone-only profiles are rejected as anchors. |

---

## 7. Where to change what

| Change type | Files | Tests to add/update |
|---|---|---|
| Colour science / measurement maths | `src/core/color.ts`, `camera-colour.ts`, `live.ts`, `colour-session.ts`, `session.ts`, `profile.ts` | Unit tests in matching `*.test.ts`; preserve gate semantics; update `docs/measurement-validation.md` and audit notes |
| Desktop UI | `src/ui/*.tsx`, `store.ts` | No DOM harness yet — add component tests if introducing one; manually verify copy honesty |
| Electron main / IPC / link | `electron/main.cjs`, `preload.cjs` | `node --check`; add link tests if extracted; re-run smoke launch |
| Windows helper | `electron/color-profile.ps1`, `display-anchor.ps1` | PowerShell parse check; manual display/anchor test; never silently target primary |
| Android capture | `android/app/src/main/java/com/benkhodabandeh/vincent/*.kt` | Add JVM tests for pure logic (see `FrameStatsTest`); compile with Gradle; manual device test |
| Android bridge/link protocol | `VincentBridge.kt`, `LinkServer.kt`, `electron/main.cjs` | Bump `BRIDGE_VERSION` only with compatibility consideration; keep PC major-version check and requestId contract aligned |
| Build/packaging/signing | `package.json`, `vite.config.ts`, `android/app/build.gradle.kts` | No secrets in source; verify `assembleRelease`, manifest, signature, `dist:win` |

### Protocol change checklist

- PC currently accepts phone bridge major version `1` (`bridgeVersion` 1.2.0). Changing major breaks compatibility.
- Every `measure` needs unique `requestId` + `patchId`; phone must echo both in `reading`/`error`; `end` echoes its `requestId`.
- Keep numeric validation and bounded receive buffer on the PC; keep busy/validation rejects on the phone.
- Do not add new message types without schema validation on both ends.

---

## 8. Testing and evidence policy

- `npm run check` must pass before any hand-off.
- Android JVM tests and release build must pass; if only local Gradle is available, state that and record the wrapper failure honestly.
- For any claim in docs/reports, label:
  - **Verified** — reproduced by a command/test or real run recorded here.
  - **Partially verified** — some evidence exists but scope is limited (e.g. boot only, simulated profile, prior build).
  - **Not verified** — implemented/traced but not executed.
  - **Not applicable** — genuinely out of scope (e.g. Level A live).
  - **Blocked** — requires hardware, reference instrument, credentials or owner/legal decision.
- Do not cite a simulator result as hardware evidence. Do not claim “complete” for implemented-but-untested features.
- Update [remediation-log.md](remediation-log.md), [release-checklist.md](release-checklist.md), and (if measurement behaviour changed) [measurement-validation.md](measurement-validation.md) / the audit.

---

## 9. Known engineering backlog

- No UI/DOM/instrumentation tests, no lint/format script, no coverage, no CI.
- No reference-instrument validation; single phone/panel tested.
- No Windows code signing; unsigned Android key not yet rotated; no R8/minify.
- No CSP; no link authentication/schema library; link/client and capture engine are large single files.
- No installer/uninstaller; portable exe only; no auto-update.
- `(removed)/reference-material/` and third-party notice bundling require owner/legal action (see [licensing-inventory.md](licensing-inventory.md)).
- Not a Git repository yet; initialise under owner control and keep `.gitignore` intact.
