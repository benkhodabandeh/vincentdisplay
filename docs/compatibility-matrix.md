# Compatibility Matrix

**Product:** Vincent Display 1.0.0
**Reviewed:** 30 December 2026

The project has real evidence for exactly **one complete hardware configuration**: a Windows 11 laptop with a built-in SDR OLED panel and one Google Pixel 7a. Everything else below is a declared requirement or an untested expectation. No emulator, virtual machine or synthetic device is counted as hardware validation.

---

## 1. Reference configuration (the only fully exercised path)

| Component | Observed / tested configuration | Evidence | Status |
|---|---|---|---|
| PC OS | Windows 11, build 10.0.28000, x64 | Host environment; Electron startup log | Verified |
| PC hardware | ASUS VivoBook Pro 16X OLED N7600PC (built-in panel) | Audit §6; display anchor | Verified |
| Display under test | ATNA60YV02-0 OLED, 3840 × 2400 physical, 60 Hz, 24-bit, SDR, Windows scale 225 % | Audit §6; app display list reported 3841 × 2401 (rounding artefact) | Verified (single panel) |
| Display anchor | `ASUS_VivoBook_Pro_16X_OLED_N7600PC_ATNA60YV02_0_19-09-2022.icm` with matching EDID panel name | Audit §6.2 | Verified (single panel) |
| Phone | Google Pixel 7a, Android 17 / SDK 37, build `CP4A.261205.008.B2` | Audit §6; brief §6 | Verified (single phone) |
| Phone camera | Back camera 0, hardware level FULL, `RAW_SENSOR` + `MANUAL_SENSOR`, 10-bit RGGB, 4624 × 3472, ISO 45–8982, exposure 0.06973–16000 ms, OIS off | Brief §6; audit §6 | Verified (single phone) |
| USB link | `adb forward tcp:8787 tcp:8787`; phone bridge 1.2.0; newline-delimited JSON | Audit §6.3; brief §12 | Verified for Level B session |
| Desktop runtime | Electron 37.10.3, Chromium bundled | Startup logs; `package.json` / `package-lock.json` | Verified |
| Node / build host | Node 22.23.1, npm 12.0.2, Windows PowerShell 5.1, JDK 21 (Temurin), Gradle 8.11.1 | This pass | Verified |
| Android toolchain | compileSdk/targetSdk 35, minSdk 29, build-tools 35.0.0, Android Gradle Plugin 8.7.3 | Gradle build log; `android/app/build.gradle.kts` | Verified (build) |

### Reference-configuration results

| Journey | Result | Status |
|---|---|---|
| Source Electron launch (`electron .`) | Stayed alive 8 s; log showed app start, Electron 37.10.3, display list; no errors | Verified (boot only) |
| Packaged portable exe launch (`release\Vincent-Display-1.0.0-portable.exe`) | Stayed alive 12 s with four child processes; log showed app start and display list; no `[Error]` lines; killed after check | Partially verified (boot only; no interactive session) |
| Level C live calibration | Earlier 30 Dec live runs existed; stored 30 Dec readings show additivity gate failure and fallback on this OLED | Partially verified (prior build; not rerun on rebuilt APK/exe) |
| Level B colour estimate end-to-end | 20 readings on the real Pixel 7a + panel, saved `vincent.colour/1` report, all gates shown; estimate trusted (held-out median ΔE₀₀ 2.28) | Verified (estimate only; prior build; no reference instrument) |
| Windows gamma ramp guard | Save → identity → read-back → restore designed and verified in earlier 30 Dec work on dev PC (brief §12); not re-run in this pass | Partially verified (earlier pass; not re-run) |
| Android debug APK on Pixel 7a | Bridge 1.2.0 installed and exercised in the earlier 30 Dec session. Continuation pass: rebuilt debug APK (UI/CSP changes) installed over existing debug build (no uninstall), launched, link/camera/read-back/dark-frame/hello/smoke RAW reading verified by logs. | Verified (debug build; smoke, not full end-to-end calibration on rebuilt UI) |
| Android release APK on a phone | Rebuilt after UI/CSP changes, signed (with exposed key), manifest non-debuggable; **not installed** (signature differs from installed debug; needs owner install decision/data handling) | Not verified |
| `adb` on the build host | Location known under Android SDK; not on PATH in this environment | Used via absolute path / app discovery; not a compatibility defect |

---

## 2. Declared platform requirements

| Platform | Supported declaration | Tested? | Notes |
|---|---|---|---|
| Windows desktop | Windows 10 / 11 x64 (electron-builder target `win portable x64`) | Only Windows 11 build 28000 x64 | Unsigned portable `.exe`; no installer/uninstaller. PowerShell 5.1 is required (`WindowsPowerShell\v1.0\powershell.exe`). |
| Android phone | Android 10+ (minSdk 29) through Android 15 (target/compile 35); back camera with `RAW_SENSOR` + `MANUAL_SENSOR` | Only Pixel 7a on Android 17 / SDK 37 | Camera is checked at runtime; unsupported phones are rejected with a readable cause. Other Android versions/OEMs are untested. |
| Browser preview | Modern browser; built with Vite 6 | Chromium via Electron/Vite dev preview only | Simulator only — no hardware access. Firefox/Safari not tested. |
| Desktop preview mode | Same Electron app without USB link (`window.vincent` absent in plain browser) | Electron launch and build | Preview labels itself simulated. |

---

## 3. Feature / platform support matrix

| Feature | Windows live desktop | Android live app | Browser preview | Verified? |
|---|---|---|---|---|
| Live Level C (gray tone + additivity-gated channels) | Yes | Capture side | No (simulated Level C) | Partially verified (core/tests; prior live evidence) |
| Live Level B camera + factory-anchor colour estimate | Yes | Capture side | No (simulated Level B) | Partially verified (one real-device run; no reference) |
| Level A reference-anchored calibration | Refused | No | Simulated only | Not applicable live |
| HDR10 / HLG | Refused in live target picker | No | Simulated definitions exist | Not applicable live |
| ICC v2.1 export + 16-bit `vcgt` | Yes (report Profile tab) | No | Yes (download, simulated data) | Verified by tests + LittleCMS probe (simulated profiles) |
| 1D `.cube` export | Yes | No | Yes (simulated data) | Verified by tests + `.cube` probe |
| Install profile in Windows Color Management | Yes (`color-profile.ps1`) | No | No (manual steps only) | Partially verified (helper validated earlier; not run in this pass) |
| Restore previous default profile | Yes | No | No | Partially verified (same) |
| Windows ramp guard + crash recovery | Yes | No | No | Partially verified (earlier forced-kill test; not re-run) |
| Display anchor discovery from EDID + factory ICC | Yes | No | Simulated anchors | Verified on host (earlier pass; helper read-only) |
| Phone camera RAW capture | No | Yes | Virtual camera only | Verified on Pixel 7a |
| Phone checks (capability, link, permission, readback, dark frames) | No | Yes | Simulated extended checks (flicker, linearity, ambient, placement) — not live | Partially verified (subset) |
| USB link status / setup / connect | Yes | Link server | No | Partially verified (Level B session earlier; no rerun) |
| Reports/history | `localStorage`, newest 15 Level C + 15 colour | No report storage (measurement sent to PC) | `localStorage` simulator | Partially verified (UI not DOM-tested) |
| Export colour report JSON / copy JSON | Yes | No | Simulated | Not verified at runtime (code trace/build only) |
| Clear saved reports/anchors | Clears reports; preview clears anchors too | No | Same UI (anchors clear) | Partially verified (typecheck/build; not clicked in browser) |
| Telemetry / account / cloud | None | None | None | Verified by static trace |

---

## 4. Untested and unsupported hardware / configurations

These are **Not verified** or explicitly out of scope. Do not claim support for them.

### Displays and Windows graphics

- Multi-monitor setups, external monitors, projectors, display docks, monitor hot-plug or display-ID changes during a session.
- Panel types other than the one tested OLED (LCD/IPS, mini-LED, wide-gamut panels, TVs, reference monitors).
- HDR10/HLG displays in HDR mode; Windows HDR; Windows 11 Auto Color Management (ACM).
- Refresh rates other than 60 Hz, VRR, BFI, flicker-sensitive panels, unusual scaling (only 225 % tested), portrait orientation, non-native resolution.
- Windows 10, Windows on ARM, Linux, macOS (Electron shell is Windows-specific: PowerShell helpers, GDI/mscms, registry).
- GPU vendors other than the tested host's configuration (no vendor-specific behaviour is coded, but not tested).
- Per-user vs system-wide ICC installation edge cases, non-admin accounts, domain policy restrictions on PowerShell or colorcpl, Windows "calibration loader" conflicts.
- Integrated/discrete GPU output routing and EDID registry quirks on other machines.

### Phones and Android

- Android 10–16 (minSdk 29 is declared, but only Android 17/SDK 37 tested).
- Non-Pixel devices, other camera HALs, logical multi-camera behaviour, 10-bit vs 12-bit RAW, non-RGGB CFA, different white/black levels, devices where Camera2 rejects optional request keys.
- Phones without `RAW_SENSOR` + `MANUAL_SENSOR` (explicitly rejected).
- Android release builds on device: the rebuilt release APK has not been installed or exercised. A rebuilt debug APK was installed over the existing debug install for smoke verification (no uninstall/data wipe). Installing the release APK over the debug install would require uninstall/signature change and owner approval.
- Android battery optimisation/background kill scenarios during long sessions; USB hubs/OTG; wireless adb.
- Android instrumentation/UI tests do not exist; only 13 JVM `FrameStatsTest` tests exist.

### Packaging and OS integration

- Windows portable exe under SmartScreen, antivirus or constrained user permissions (unsigned build).
- Windows code signing, installer/uninstaller, auto-update, Start menu shortcuts.
- `adb` version matrix; minimal platforms where `adb` is absent or where USB drivers differ.
- Non-English Windows locales and non-ASCII paths in `%TEMP%` / `%APPDATA%` (ICC text folding is tested, filesystem paths are not).
- Accessibility: keyboard-only use, screen readers, high-contrast themes, reduced motion, DPI scaling beyond the reference host.

---

## 5. Build and toolchain compatibility

| Tool | Required | Actually used / observed | Status |
|---|---|---|---|
| Node.js | ≥ 20 (declared in `package.json`) | 22.23.1 | Verified |
| npm | Bundled with Node | 12.0.2 | Verified |
| TypeScript | 5.9.x (lockfile 5.9.3) | `tsc --noEmit` passes | Verified |
| Vite / Vitest | 6.4.6 / 3.2.7 | Build + 166 tests pass | Verified |
| electron-builder | 26.18.0 | Builds portable x64; cached dependencies | Verified |
| JDK | 17+ recommended | Temurin 21 | Verified |
| Gradle | Wrapper pinned to 8.11.1 | Local Gradle 8.11.1; wrapper download failed (SSL/stream error) | Partially verified |
| Android SDK | Platform 35, build-tools 35.0.0 | Default `%LOCALAPPDATA%\Android\Sdk`; `ANDROID_HOME` unset | Verified via `local.properties` |
| Python / Pillow / LittleCMS | Only for independent ICC probe | Pillow 12.2.0, LittleCMS 2.18 (earlier pass) | Verified (earlier) |

---

## 6. How to add a verified row

A configuration belongs in section 1 only when someone has recorded:

1. OS build, app version/artifact hash, phone model/build/camera ID, display EDID/panel model and connection path.
2. A complete Level C or Level B session (or the specific feature under test), with gate results and warnings.
3. Evidence saved in `docs/` (log excerpt, report JSON or audit entry).
4. Limitations/retries/noise and who ran it, when, and on which build.

Until then, add it to section 4 as untested.
