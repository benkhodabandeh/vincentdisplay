# Contributing and Build Guide

Vincent Display 0.1.0 — developed by Benyamin Khodabandeh.

Read [measurement-validation.md](measurement-validation.md) and
[tested-hardware.md](tested-hardware.md) first. They explain what the tool may
claim and which hardware has actually been tested.

## Ground rules

1. **Keep the claims honest.** Level C is an unanchored diagnostic. Level B is
   a camera + factory-profile estimate. Never add wording that presents either
   as a colorimeter or certified measurement. Level A and HDR live paths are
   not implemented; keep them refused.
2. **Keep the simulator labelled.** The browser preview uses virtual hardware.
   Never use a simulator result as evidence for real hardware.
3. **Never commit secrets.** `android/keystore.properties`, `*.jks`,
   `android/local.properties`, `dist/`, `release/` and phone build assets are
   gitignored. Keep them out of Git.
4. **Do not loosen a gate to make a test pass.** Full-drive additivity ≤ 2 %,
   clipped-reading rejection, `requestId` matching, strict display targeting
   and gamma-ramp read-back are safety and honesty checks.
5. **Do not change display settings or delete user data during tests** unless
   that is the test you mean to run. A live session saves and restores the
   gamma ramp; make sure it is restored before you finish.
6. **Keep changes small and run `npm run check` before you open a pull
   request.**

## Requirements

| Tool | Needed for | Version used |
|---|---|---|
| Windows 10/11 x64, PowerShell 5.1 | Desktop app and helpers | Windows 11 |
| Node.js ≥ 20, npm | Web UI, core, tests, Electron | Node 22.23.1 |
| JDK 17+ | Android build | Temurin 21 |
| Android SDK platform 35, build-tools 35.0.0 | Android build | 35.0.0 |
| Gradle | Android build | Wrapper pinned to 8.11.1 |
| Wi-Fi or mobile hotspot | Live phone sessions | Phone and PC on the same network. No `adb`, USB cable or phone settings needed. |

Point the Android build at your SDK in `android/local.properties` (gitignored):

```properties
sdk.dir=C\:\\Users\\<you>\\AppData\\Local\\Android\\Sdk
```

or set `ANDROID_HOME` / `ANDROID_SDK_ROOT`.

## Install, test and run

From the repository root:

```powershell
npm ci                 # install exact dependencies from the lockfile
npm run check          # typecheck + 166 unit tests + production web build
```

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server at `http://127.0.0.1:5173` (browser simulator, no hardware) |
| `npm run build` | Typecheck and build the web UI into `dist/` |
| `npm run typecheck` | Strict TypeScript check |
| `npm run test` | Vitest unit tests (`src/core/*.test.ts`) |
| `npm run preview` | Serve the built `dist/` locally |
| `npm run desktop` | Run Electron against the built `dist/` (run `npm run build` first) |
| `npm run desktop:dev` | Electron against the Vite dev server (start `npm run dev` first) |
| `npm run dist:win` | Build and package `release/Vincent-Display-<version>-portable.exe` |

The build injects `__APP_VERSION__` from `package.json`. Keep `package.json`,
`android/app/build.gradle.kts` (`versionName`/`versionCode`) and
`CHANGELOG.md` in step.

Where each mode runs:

- Browser (`npm run dev` / `npm run preview`) → simulator UI only. No camera,
  no anchor, no Windows integration.
- Electron (`npm run desktop` or packaged exe) → live desktop app with real
  displays, the patch window, the phone link and the PowerShell helpers.
- Android APK → the WebView picks the live UI when `window.VincentNative`
  exists. The same page in a plain browser shows the simulator.

## Android build and tests

Gradle copies `dist/mobile.html` and `dist/assets/**` into
`android/app/src/main/assets/www/` before every build, so build the web app
first:

```powershell
npm run build
cd android
.\gradlew.bat testDebugUnitTest --console=plain   # 13 JVM tests (FrameStats)
.\gradlew.bat assembleDebug --console=plain
.\gradlew.bat assembleRelease --console=plain     # signed when signing is configured
```

If the wrapper cannot download Gradle, use a local Gradle 8.11.1:
`gradle -p android testDebugUnitTest --console=plain`.

### Release signing

`android/app/build.gradle.kts` reads signing from:

- `android/keystore.properties` (gitignored): `storeFile` (relative to
  `android/`), `storePassword`, `keyAlias`, `keyPassword`; or
- environment variables `VINCENT_KEYSTORE_FILE`, `VINCENT_KEYSTORE_PASSWORD`,
  `VINCENT_KEY_ALIAS`, `VINCENT_KEY_PASSWORD`.

Without either, Gradle builds an unsigned release APK. Back up the keystore
and passwords somewhere safe: an app update must be signed with the same key.

Check a built APK (replace `35.0.0` with your build-tools version):

```powershell
$bt = "$env:LOCALAPPDATA\Android\Sdk\build-tools\35.0.0"
& "$bt\aapt2.exe" dump badging android\app\build\outputs\apk\release\app-release.apk |
  Select-String 'package:|uses-permission'
& "$bt\apksigner.bat" verify --print-certs android\app\build\outputs\apk\release\app-release.apk
```

A good release build has no `debuggable` attribute, only `CAMERA` and
`INTERNET` permissions, and passes `apksigner verify`.

## Desktop packaging

```powershell
npm run dist:win
```

This packages `release/Vincent-Display-<version>-portable.exe` (portable x64).
`LICENSE` and `THIRD_PARTY_NOTICES.md` are copied into the package resources.
The exe is unsigned unless a Windows code-signing certificate is configured in
the build environment. To smoke-test a build:

```powershell
$p = Start-Process -FilePath (Resolve-Path 'release\Vincent-Display-0.1.0-portable.exe') -PassThru
Start-Sleep -Seconds 12
Get-Content "$env:APPDATA\Vincent Display\logs\vincent.log" -Tail 20
& taskkill /PID $p.Id /T /F
```

## Live test with a phone and a PC

You need a RAW-capable Android phone, a Wi-Fi network (or the phone's mobile
hotspot) and a display you are allowed to test. A spare or secondary display is
safest. No USB debugging or `adb` is needed.

1. Build and install the app: `npm run build`, then
   `cd android && .\gradlew.bat assembleRelease`. Copy
   `app\build\outputs\apk\release\app-release.apk` to the phone (USB file
   transfer, cloud drive or a message to yourself), open it on the phone and
   allow installing from that app. Grant camera permission. (If you already use
   `adb`, `adb install -r ...` also works, but it is not required.)
2. Open the Vincent app on the phone and keep it on the **Meter** tab.
3. Join the phone and the PC to the same Wi-Fi network — or turn on the phone's
   mobile hotspot and connect the PC to it. Turn off any VPN for the session.
4. Start the desktop app and press **Find my phone** on Home. Check the camera
   and bridge line. If discovery fails, the app also accepts the phone address
   shown on the phone's Meter tab.
5. **Level C:** press **Calibration**, pick the display under test, pick a
   target, confirm phone placement and start. The patch window fills the
   target display and the gamma ramp is saved, set to identity and read back.
   Do not move the phone or change the room light.
6. **Level B:** open **Colour estimate**, pick the display, read the factory
   anchor, confirm placement and start. Read the trust gates and warnings.
7. **Profile (Level C only):** open the report's **Profile** tab to export the
   ICC file or `.cube` LUT, or press **Set in Windows Color Management**. Use
   **Restore** to bring back the previous default profile.
8. Close the apps. The log shows the ramp restore. If the app crashed, the
   next start recovers the saved ramp from `ramp-guard-<id>.json`.

### Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Phone not found | Check both devices are on the same Wi-Fi name (not a guest network), the phone is on Wi-Fi rather than mobile data only, and VPNs are off. Press **Find my phone** again, or type the address shown in the phone app's Meter tab. |
| Link connection refused or timeout | Keep the Vincent app open on the Meter tab; press **Find my phone** again; check the Windows firewall allows ports 8787/TCP and 8788/UDP; check nothing else uses port 8787. If the Wi-Fi isolates clients, use the phone's mobile hotspot. |
| Phone address keeps changing | The router gives the phone a new address. Press **Find my phone**, or reserve a fixed address for the phone in the router. |
| "This camera cannot take meter readings" | The phone lacks `RAW_SENSOR` or `MANUAL_SENSOR`. Use a supported phone. |
| Ramp-guard refusal | Windows refused the identity ramp or its read-back. Close other colour tools (f.lux, Night Light, vendor utilities), turn off HDR/ACM, retry. |
| Release APK is unsigned | No `keystore.properties` or `VINCENT_KEYSTORE_*` variables found. Configure signing. |
| Gradle wrapper download fails | Network or proxy blocks `services.gradle.org`. Use local Gradle 8.11.1 or pre-fill `~/.gradle/wrapper/dists`. |
| No display anchor for Colour estimate | The display has no usable EDID/ICC. The app may use nominal EDID primaries with a warning, or refuse. |

## Where to change what

| Change | Files | Checks |
|---|---|---|
| Colour science, measurement maths | `src/core/color.ts`, `camera-colour.ts`, `live.ts`, `colour-session.ts`, `session.ts`, `profile.ts` | Unit tests in matching `*.test.ts`; keep gate logic intact; update `docs/measurement-validation.md` |
| Desktop UI | `src/ui/*.tsx`, `store.ts` | No DOM test harness yet; check wording and run the browser preview |
| Onboarding, tutorial replay, placement animation | `src/ui/Onboarding.tsx`, `src/ui/PlacementGuide.tsx`, `src/ui/store.ts`, `src/styles.css`, `src/mobile/mobile.css` | Clear `localStorage` (`vincent.prefs.v1`) to see first launch again; check with `prefers-reduced-motion` |
| Electron main, IPC, link client | `electron/main.cjs`, `preload.cjs`, `src/types.d.ts` | `node --check electron/main.cjs electron/preload.cjs`; smoke-launch the app |
| Windows helper scripts | `electron/color-profile.ps1`, `display-anchor.ps1` | PowerShell parse check; test on a spare display; never fall back to the primary display |
| Android capture | `android/app/src/main/java/com/benkhodabandeh/vincent/*.kt` | JVM tests for pure logic (`FrameStatsTest`); Gradle build; device test |
| Android bridge, link protocol | `VincentBridge.kt`, `LinkServer.kt`, `electron/main.cjs` | Change `BRIDGE_VERSION` only with a compatibility plan; keep `requestId` handling aligned |
| Branding, version, update check | `src/core/brand.ts`, `src/core/update.ts`, `src/mobile/MobileSettings.tsx`, `src/ui/settings.tsx`, `package.json` | Keep PC and phone wording in step |
| Build, packaging, signing | `package.json`, `vite.config.ts`, `android/app/build.gradle.kts` | No secrets in source; verify release APK and exe |

### Phone link notes

- The PC accepts bridge major version `1` (currently 1.3.0). A major bump
  breaks compatibility with older phone builds.
- The phone listens on all interfaces on TCP 8787 and answers UDP discovery
  probes on 8788 with its name and local IPv4 addresses. The PC broadcasts to
  the local subnet broadcasts, then falls back to probing port 8787 across the
  local /24 subnet, then accepts a manually entered address.
- Every `measure` needs a unique `requestId` and `patchId`; the phone echoes
  both in `reading` and `error`, and in `end`.
- Keep numeric validation and the 64 KiB receive limit on the PC, and the
  busy/validation checks on the phone.
- Add a new message type only with validation on both ends.

## Checks before a pull request

```powershell
npm run check                          # typecheck, tests, build
node --check electron/main.cjs
node --check electron/preload.cjs
cd android; .\gradlew.bat testDebugUnitTest --console=plain
```

CI in `.github/workflows/ci.yml` runs the web checks and the Android JVM tests
on every push and pull request to `main`.

## Known gaps and ideas

- No UI or instrumentation tests, no lint script and no coverage report.
- No reference-instrument validation; only one phone and one display tested.
- Android release build is not minified (R8 off).
- The phone link is unauthenticated and plain JSON; it relies on the local
  network boundary (a trusted Wi-Fi network or your own phone hotspot). See
  [SECURITY.md](../SECURITY.md).
- No installer, no auto-update; the update check only reports a newer release.
- Large single files (`electron/main.cjs`, `CaptureEngine.kt`,
  `src/core/session.ts`) could be split for easier review.
- HDR/ACM detection and a post-install verification pass are not built yet.
