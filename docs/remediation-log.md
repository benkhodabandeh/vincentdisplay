# Remediation Log

**Product:** Vincent Display 1.0.0
**Workspace:** local repository root (machine-specific absolute path omitted)
**Pass:** production-readiness follow-up, 30 December 2026
**Version control:** the directory is **not a Git repository**; there are no commits, branches or diffs. Changes exist on disk only.

This log records the work done in this pass, on top of the earlier same-day measurement/Level B audit (`docs/audit-2026-12-30.md`). The earlier audit's measurement, profile and Windows-helper fixes are baseline, not repeated here. Each entry lists files, change, verification and rollback.

---

## 1. Baseline at start of this pass

| Check | Baseline result | Status |
|---|---|---|
| `npm run typecheck` | Pass | Verified |
| `npx vitest run` | 6 files, 166 tests passed | Verified |
| `npm run build` | Pass | Verified |
| `node --check electron/main.cjs` / `preload.cjs` | Pass | Verified |
| PowerShell parse of `electron/*.ps1` | 0 errors | Verified |
| Android JVM tests (local Gradle 8.11.1, offline) | `FrameStatsTest`: 13 tests, 0 failures | Verified |
| Electron source launch smoke (8 s) | Stayed alive; log `Vincent Display 1.0.0 start · Electron 37.10.3`, display list, no errors | Verified (boot) |
| Existing `release/` artifacts | Portable exe + APK built 21:34–21:37 local, predating all edits; Android release debuggable; signing credentials in source | Baseline defect state |

No `gradlew`/wrapper existed; `gradle` was not on PATH; `adb` not on PATH and no phone attached. No reference colorimeter. Baseline docs included `docs/audit-2026-12-30.md`, `docs/vincent-display-brief.md` and reference-material research notes; no README, no `.gitignore`, no project licence file.

---

## 2. Changes in this pass

| ID | Area | Files | Change | Verification | Status / rollback |
|---|---|---|---|---|---|
| **R-01** | Android release signing & debuggability | `android/app/build.gradle.kts`; created local gitignored `android/keystore.properties` | Removed plaintext signing password/key path from source. Signing config now loads `storeFile`/`storePassword`/`keyAlias`/`keyPassword` from `android/keystore.properties` or `VINCENT_KEYSTORE_FILE`, `VINCENT_KEYSTORE_PASSWORD`, `VINCENT_KEY_ALIAS`, `VINCENT_KEY_PASSWORD` env vars. Missing config → warning + unsigned release. Set `isDebuggable = false` for release. | `assembleRelease --offline` BUILD SUCCESSFUL; `lintVitalRelease` passes; manifest dump has no `debuggable`; `apksigner` validates. | Implemented / build-verified. **Key rotation still required** (old key reused for rebuilt APK). Rollback: restore previous `build.gradle.kts` (not recommended; re-exposes secrets and debuggable flag). |
| **R-02** | Android WebView debugging | `android/.../MainActivity.kt` | `WebView.setWebContentsDebuggingEnabled()` now enabled only when `ApplicationInfo.FLAG_DEBUGGABLE` is set. Release builds keep remote debugging off. | Static trace + release manifest non-debuggable + successful release build. | Implemented / build-verified; runtime on a release device not verified. |
| **R-03** | Secret/build hygiene | `.gitignore` (new) | Ignore `node_modules/`, `dist/`, `release/`, Android build dirs, synced `assets/www`, `local.properties`, keystores/`keystore.properties`/`*.jks`/`*.keystore`/`*.p12`/`*.pfx`, `reverse/`, `.env*`, `*.log`, OS noise, `.cloud-attachments/`, `.freebuff/`. | File content reviewed. Directory not a Git repo, so Git ignore matching itself not yet tested. | Implemented. Rollback: delete file (not recommended). |
| **R-04** | Electron link client robustness | `electron/main.cjs` | Guarded `data`/`connect`/`close` handlers with `link.sock === sock` so stale sockets cannot mutate current link state or fail current pending requests. Added `MAX_LINK_BUFFER_CHARS = 64 * 1024`; overflow logs and drops the socket. Wrapped `sock.write` in measure/end in try/catch to fail pending request cleanly. | `node --check` pass; source & packaged launch clean; static trace. Socket race not dynamically reproduced. | Resolved in code / syntax+launch verified. Rollback: revert those hunks (loses crash/DoS protection). |
| **R-05** | Patch-window navigation isolation | `electron/main.cjs` | Patch window denies window-open and prevents navigation (`setWindowOpenHandler` deny; `will-navigate` prevented), matching the main window's restrictions. | `node --check`; static trace; launch. | Implemented / static verified. |
| **R-06** | Electron IPC sender validation | `electron/main.cjs` | Added `isMainSender(event)` gate to all privileged IPC handlers (link, adb, displays, patch, log, external link, display anchor, color actions); `vincent:patch-ready` accepts only `event.sender === patchWin.webContents`. Denied calls return structured `FORBIDDEN`/empty results. | `node --check`; static trace; source + packaged launch; earlier renderer flows not re-executed. | Resolved in code / launch verified. Rollback: revert hunks (re-opens patch-window IPC abuse). |
| **R-07** | Version single source | `vite.config.ts`, `src/types.d.ts`, `src/App.tsx`, `src/ui/settings.tsx`, `src/mobile/LiveApp.tsx` | Vite `define` injects `__APP_VERSION__` from `package.json` version; UI uses `v{__APP_VERSION__}` instead of three hardcoded `1.0.0` strings. | `npm run typecheck`, build pass; built bundle contains injected version; packaged log reports 1.0.0. | Implemented / build-verified. |
| **R-08** | Settings data clearing honesty | `src/ui/store.ts`, `src/App.tsx`, `src/ui/settings.tsx` | Added `clearAnchors()`; wired through `onClearAnchors`. Browser preview “Clear saved reports and anchors” now clears tone reports, colour reports and anchors; disabled state includes anchors; toast matches; live still clears reports only. | Typecheck, build, 166 tests pass; UI not clicked in a browser. | Implemented / build-verified; runtime UI Not verified. |
| **R-09** | Preview copy honesty | `src/ui/overview.tsx`, `src/ui/settings.tsx` | Browser preview no longer says “Color you can trust” / “Every reading is anchored to a real reference”. Headline is “Calibration, simulated.”; lede/footnote states no real reference and that live build produces only Level C; settings about distinguishes simulated preview, live Level C / Level B meaning, and what is not in the build. | Static copy trace; typecheck/build pass. | Implemented. |
| **R-10** | Remove fake live revert control | `src/ui/results.tsx`, `src/ui/reports.tsx` | “Revert simulated display” button now appears only when `result.simulated` and not diagnostic/reverted; chip “Simulated display reverted”; reports toast says “Simulated display restored to its native state”; live reports no longer show a button that only flipped a stored flag. | Static trace; typecheck/build/tests pass. | Implemented / build-verified; UI click not tested. |
| **R-11** | Package metadata & verification script | `package.json` | Added `"license": "UNLICENSED"`, `"engines": { "node": ">=20" }`, and `"check": "npm run typecheck && npm run test && npm run build"`. Kept `"private": true`. | `npm run check` passes. No existing license/notice files changed. | Implemented. |
| **R-12** | Gradle wrapper | `android/gradlew`, `android/gradlew.bat`, `android/gradle/wrapper/gradle-wrapper.jar`, `gradle-wrapper.properties` | Generated wrapper pinned to Gradle 8.11.1 via local Gradle `wrapper` task. | Wrapper files generated; **bootstrap test failed** on download from `services.gradle.org` with SSL/stream error in this environment. All Android results instead use local Gradle 8.11.1. | Partially resolved / wrapper bootstrap Not verified. Fallback documented in README/CONTRIBUTING. |
| **R-13** | Windows portable rebuild + smoke | `release/Vincent-Display-1.0.0-portable.exe`, `release/builder-debug.yml`, `dist/` | `npm run dist:win` rebuilt after final code/package changes. | Exit 0; 93,158,413 bytes, SHA-256 `B680C48DA89DBBA5ACA03FA3CFACADF3E216308E64104B1A761994D14DF83EC4`, built 30 Dec 22:15:20 local; electron-builder reports unsigned. Smoke-launched 12 s: four `Vincent Display` child processes alive, log delta 244 bytes showing start + display list, no `[Error]`; process tree killed. | Built + boot-verified; interactive/live session **Not verified**; unsigned. |
| **R-14** | Android release rebuild + verify | `android/app/src/main/assets/www/`, `android/app/build/outputs/apk/release/app-release.apk`, `release/Vincent-Display-Android-1.0.0.apk` | Local Gradle 8.11.1 `testDebugUnitTest assembleRelease --offline` after `dist/` rebuild; synced mobile assets; copied APK to `release/`. | BUILD SUCCESSFUL in 7 s; tests 13/0/0; APK 5,929,810 bytes, SHA-256 `9BD2DADC998AFF7E49C8396C44E14BE4E738270CDAE3D6ACC694AE2E9C4BD51C`, built 30 Dec 22:01:47 local; manifest non-debuggable; signature verifies with old key. | Built/signature-verified; **not installed on phone**; key must be rotated. |
| **R-15** | Documentation deliverables | `README.md`; `docs/production-readiness-report.md`, `architecture.md`, `measurement-validation.md`, `compatibility-matrix.md`, `feature-control-matrix.md`, `security-privacy-review.md`, `licensing-inventory.md`, `remediation-log.md`, `release-checklist.md`, `CONTRIBUTING.md` | Added README and plan deliverables grounded in audit + this pass's evidence with explicit Verified/Partially verified/Not verified/Not applicable/Blocked labels and NOT READY verdict. | Reviewed against actual commands/artifacts; links checked (see §4). | Implemented (docs). |
| **R-16** | Final verification run | No source edits | Re-ran `npm run check`, `npm test`, `npm run typecheck`, `node --check`, PowerShell parser, local Gradle tests/release build, `npm run dist:win`, packaged smoke launch and artifact hashes after all edits. | Results in §3. | Verified as recorded. |

### Things intentionally **not** done

- Did not delete `android/keystore/vincent-release.jks`, user data, `(removed)/reference-material/`, or tool directories (destructive; owner decision).
- Did not rotate signing credentials, change release identity, or create a new keystore (owner action; must be done deliberately).
- Did not add a `LICENSE` choosing a legal licence, or invent ownership for `build/icon.ico` (owner decision).
- Did not perform any live Windows gamma-ramp writes, OS display changes, HDR/ACM changes, or install a phone APK (no phone attached; destructive display tests not authorised in this pass).
- Did not write into Git, commit, push, tag or publish anything (not a Git repository; publishing not authorised).
- Did not loosen measurement gates or change measurement maths in this pass.

---

## 3. Final verification evidence (after all edits)

All commands run from the repository root on 30 December 2026 unless noted.

| Check | Command | Result | Status |
|---|---|---|---|
| Typecheck | `npm run typecheck` | exit 0 | Verified |
| Unit tests | `npm test` / embedded in `npm run check` | **6 files passed, 166 tests passed** (3.15 s) | Verified |
| Production web build | `npm run build` / `npm run check` | Pass; rebuilt `dist/` (`main-orDqarAL.js`, `mobile-BH74mVj9.js`, fonts, CSS) | Verified |
| Electron syntax | `node --check electron/main.cjs`; `node --check electron/preload.cjs` | exit 0 both | Verified |
| PowerShell parse | PowerShell `Parser::ParseFile` on `color-profile.ps1`, `display-anchor.ps1` | 0 errors each | Verified |
| Windows package | `npm run dist:win` | exit 0; portable exe 93,158,413 bytes; unsigned (signing skipped) | Verified (built, unsigned) |
| Packaged exe launch | `Start-Process release\Vincent-Display-1.0.0-portable.exe`; 12 s; read log delta; `taskkill /T /F` | Launcher + 4 child processes alive; log delta 244 bytes: `18:45:37.233Z [App] Vincent Display 1.0.0 start · Electron 37.10.3`, `18:45:37.237Z [App] displays: Display 1 · primary · built-in 3841x2401@60 24-bit`; no `[Error]`; killed PIDs 5184, 8540, 8820, 11512, 23160. | Partially verified (boot only) |
| Android tests + release | `gradle.bat -p android testDebugUnitTest assembleRelease --console=plain --offline` (local Gradle 8.11.1) | BUILD SUCCESSFUL in 7 s; `FrameStatsTest` tests=13 failures=0 errors=0; APK 5,929,810 bytes, SHA-256 `9BD2DADC…BD51C` | Verified (build/tests) |
| Release manifest | `aapt2 dump xmltree release\Vincent-Display-Android-1.0.0.apk --file AndroidManifest.xml` | versionCode=2, versionName=1.0.0, compileSdk=35, no `debuggable` attribute | Verified |
| Release signature | `apksigner verify --print-certs release\Vincent-Display-Android-1.0.0.apk` | Valid; signer `CN=Benyamin Khodabandeh, O=Vincent Display, C=IR`; SHA-256 `e3c349ab…b58a0a9` (old exposed key) | Verified (compromised key) |
| Gradle wrapper bootstrap | `.\\android\\gradlew.bat -p android testDebugUnitTest --console=plain` | Failed downloading `gradle-8.11.1-bin.zip` (SSL/stream error) | Not verified (environment) |
| Documentation links | Manual cross-check of README/doc filenames | All linked docs present after this pass | Verified |

### Artifact record

| Artifact | Bytes | Local time | SHA-256 |
|---|---:|---|---|
| `release/Vincent-Display-1.0.0-portable.exe` | 93,158,413 | 2026-12-30 22:15:20 | `B680C48DA89DBBA5ACA03FA3CFACADF3E216308E64104B1A761994D14DF83EC4` |
| `release/Vincent-Display-Android-1.0.0.apk` | 5,929,810 | 2026-12-30 22:01:47 | `9BD2DADC998AFF7E49C8396C44E14BE4E738270CDAE3D6ACC694AE2E9C4BD51C` |

---

## 4. Not verified / blocked after this pass

| Item | Why | Status |
|---|---|---|
| Physical Android release APK install and session | No phone/adb attached; prior real-device evidence used debug build before rebuild | Blocked |
| Live ramp-guard save/restore/read-back in this pass | Requires physical display session; earlier evidence recorded in brief §12 | Not verified this pass |
| Packaged exe in live session / interactive screens | Boot-only smoke test performed | Not verified |
| Reference-instrument validation | No colorimeter/spectroradiometer | Blocked |
| Non-Pixel phone, second panel, multi-monitor, HDR/ACM, scaling | Hardware unavailable | Not verified |
| Gradle wrapper clean bootstrap | Distribution download failed in environment | Not verified (network) |
| UI click-through, keyboard-only, screen reader, contrast, DOM tests | No UI automation; not performed | Not verified |
| Performance/soak profiling | Not performed | Not verified |
| Android signing key rotation | Owner/credential action; cannot be done safely by agent | Blocked on owner |
| Legal/licensing/provenance decisions | Owner/legal action | Blocked on owner/legal |
| Windows code signing | No certificate | Blocked |

---

## 5. Hand-off summary

- The code-level fixes in R-01 through R-11 are on disk; `npm run check` passes; Android tests/release build pass; both release artifacts were rebuilt after the fixes and the portable exe was smoke-launched.
- The project remains **NOT READY** for public release. The unresolved blockers are: exposed Android signing key (rotation), unsigned Windows exe, legal/provenance decision for `(removed)/reference-material/` and reference-material notes, no project licence/third-party notices, no release APK install/hardware validation of rebuilt artifacts, and no reference-instrument validation.
- See [`release-checklist.md`](release-checklist.md) for the gates that must close and [`production-readiness-report.md`](production-readiness-report.md) for the scorecard and verdict.

---

## 6. Continuation pass (30 Dec 2026, UI/UX + mobile + real-device smoke)

This pass continued after the checkpointed redesign work. It focused on the mobile app UI/UX (user-reported: too much information, needs to be simple, user-friendly, 2027-fashioned, not generic AI-looking), feasible hardening, and real-device checks on the connected Pixel 7a.

| ID | Area | Files | Change | Verification | Status / rollback |
|---|---|---|---|---|---|
| **R-17** | Mobile UI redesign (Live app) | `src/mobile/LiveApp.tsx`, `src/mobile/mobile.css`, `src/mobile/device.tsx` | Reworked live meter into a task-first flow: calm header (Vincent/Capture + status pill), clear state headline/lede (`Ready to measure` / `Set up the meter`), compact status card (PC link, camera, placement), primary actions only when needed, placement confirmation with collapsible “How to place it” and camera preview (preview hidden by default). Session/idle/finished cards simplified; RAW/technical details kept but de-emphasised. Checks UI collapses passing rows (failures stay open), uses a neutral waiting dot before a run, and keeps cause/next-action visible for failures. Device tab copy made honest: Level A unavailable live, Level B “Camera + factory-profile estimate” (not certified), Level C diagnostic/no absolute claims. Fixed stale “Spectrally modelled”/“color accuracy” wording in `LiveApp.tsx` and `device.tsx`. Ignored internal diagnostic patch jobs/readings (`patchId >= 9000`) in the session UI. | `npm run typecheck` pass; `npm run check` pass (6 files, 166 tests; build). Real-device launch/log verified (see R-21). Visual layout not screenshot-reviewed by model (image input unavailable); screenshots were captured on disk during the pass. | Implemented / build+tests verified / device launch verified. Rollback: revert the three files. |
| **R-18** | Mobile visual system | `src/mobile/mobile.css`, `mobile.html` | Appended a “quiet instrument” mobile layer: warm graphite palette (matching desktop), 1px rules, no glow gradients, flat surfaces, clearer typography, 44px+ touch targets, safe-area-aware content padding and bottom nav (`env(safe-area-inset-bottom)`), focus-visible outlines, reduced-motion support. Updated mobile theme-color to `#0e0d0b`. | Build pass; APK contains rebuilt mobile bundle; phone launch clean (no WebView console fatal/CSP errors observed in filtered logcat). | Implemented / build-verified. |
| **R-19** | Desktop small polish | `src/styles.css` | Removed the old <=1220px sidebar icon-rail collapse that hid nav labels/counts and made navigation ambiguous; kept content padding / responsive grid rules. | `npm run build` pass; desktop dev route smoke via CDP eval showed nav labels present and no horizontal overflow on Home. | Implemented / limited verification. |
| **R-20** | Build-time CSP | `vite.config.ts`, built `dist/index.html`, `dist/mobile.html`, `dist/patch.html` | Added build-time CSP meta injection (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'`). Dev server unchanged (plugin `apply:'build'`). `style-src 'unsafe-inline'` retained because the patch page includes an inline style block and React uses style props. | Built dist contains CSP meta in all three HTML outputs; Android app loaded page successfully after rebuild/install; no CSP errors seen in filtered logcat. | Implemented / build+launch verified. |
| **R-21** | Real-device smoke (Pixel 7a, rebuilt debug APK) | `android/app/build/outputs/apk/debug/app-debug.apk` installed on connected device | Rebuilt debug APK with local Gradle 8.11.1 (`assembleDebug --offline`) after `npm run build`; installed over existing debug-signed app (`adb install -r`, same debug signature) — **no uninstall/data wipe**. Launched app. | Device: Pixel 7a (`35111JEHN11103`, Android 17 SDK 37). Log evidence: app start, WebView loaded `https://appassets.androidplatform.net/assets/www/mobile.html`, link listening on `127.0.0.1:8787`, `UI ready · bridge 1.2.0`. Camera check: RAW opened (`camera 0`, RAW 4624x3472 RGGB, ISO 45..8982, exposure 0.06973..16000ms), read-back ok, dark-frame patch 9001 completed (2 frames, 20ms, mean 0.0028/0.0047/0.0026, se 0.25%, flags `["near-floor"]`). Link/handshake: PC connected over adb-forwarded TCP; hello received with full capabilities. Smoke measure: patch 9999 requestId `smoke-1` returned real RAW reading (2 frames, 9.99ms, near-floor, requestId echoed). | Partially verified (real device, real camera/link path, not a full calibration session). |
| **R-22** | Release artifacts rebuilt after UI/CSP changes | `release/Vincent-Display-Android-1.0.0.apk`, `release/Vincent-Display-1.0.0-portable.exe`, `release/win-unpacked/` | Rebuilt release APK (`testDebugUnitTest assembleRelease --offline`) and Windows portable (`npm run dist:win`). | Android: BUILD SUCCESSFUL (68 tasks, 6 executed), 13 tests/0 failures; APK 5,934,146 B, SHA-256 `6D3E8DD417FA2770BE3C630909133B67ACAAC3C7F7C37B784D25F5924EF04F2B`, 2026-12-30 23:19:56 local; signed with existing (exposed) release key; **not installed**. Windows: portable 93,163,336 B, SHA-256 `AF8F9A28578A96B5A46DAF22E2351C325AB4FB4ACCC4FB90E76906C533C19C16`, 2026-12-30 23:22:06 local; unsigned. Unpacked exe smoke-launched 12 s: 4 processes, log `start ... Electron 37.10.3` + display list, no `[Error]`. Portable-launcher smoke was inconclusive while a dev instance held user-data; unpacked build from same packaging run booted cleanly. | Built + smoke-verified (boot). Release APK not hardware-validated. |

### Verification after this continuation pass

| Check | Result | Status |
|---|---|---|
| `npm run typecheck` | pass | Verified |
| `npm run check` (typecheck + 166 tests + build) | pass | Verified |
| `node --check electron/main.cjs electron/preload.cjs` | pass (unchanged this pass) | Verified |
| Android debug build/install/launch (Pixel 7a) | installed, launched, link/UI ready | Verified |
| Android real camera smoke (dark frame + read-back) | patch 9001 completed, RAW read-back ok | Verified |
| Android-PC link handshake + smoke measure | hello + patch 9999 reading with requestId | Verified |
| Full Level C / Level B end-to-end on rebuilt app | not run | Not verified |
| Rebuilt release APK installed on phone | no (would require uninstall/signature change) | Blocked by owner/install decision |
| Packaged Windows interactive session | not run | Not verified |

### Verdict impact

Verdict remains **NOT READY**. This pass improves UI/UX clarity, mobile usability, build-time CSP hardening, and real-device smoke evidence on the connected Pixel 7a, but does **not** close the hard gates: Android signing key rotation, legal/provenance decision for `reverse/`, reference-instrument validation, Windows code signing / signed release, licence/notice bundling decision, and full rebuilt-release hardware validation.

### Follow-up: production Android build (same day)

| ID | Area | Files | Change | Verification | Status |
|---|---|---|---|---|---|
| **R-23** | Production Android signing/build | ndroid/app/build.gradle.kts (versionCode 3), ndroid/keystore/vincent-upload.jks (new, gitignored), ndroid/keystore.properties (new, gitignored), removed old ndroid/keystore/vincent-release.jks | Generated a new local production upload keystore/key (RSA 2048, PKCS12) and configured Gradle to sign release with it via gitignored ndroid/keystore.properties. Bumped versionCode to 3. Old exposed keystore removed from workspace. | gradle -p android clean testDebugUnitTest assembleRelease --offline BUILD SUCCESSFUL (69 tasks). APK signed/verified (new cert SHA-256 428bc0fe...d97e3a, CN=Benyamin Khodabandeh, O=Vincent Display, C=US), versionCode 3, not debuggable. | **Implemented / verified build+signature.** Owner must back up keystore/passwords securely; key is local and not printed. |
| **R-24** | Install production APK on phone | elease/Vincent-Display-Android-1.0.0.apk | Backed up/preserved prior logs where accessible; uninstalled debug-signed app from Pixel 7a (data wiped); installed production release APK. | db uninstall Success; db install Success; package shows versionCode 3, signing cert 428BC0F...; launch log shows page loaded, link listening, UI ready · bridge 1.2.0, no fatal errors. adb forward restored. | **Verified on Pixel 7a.** |

Notes: The production APK is the shipped Android artifact (release, non-debuggable, signed). The user must securely store the new keystore/passwords; they are not in source control and were not printed.

## 7. GitHub-ready pass (31 December 2026)

This pass prepared the repository for publication on GitHub. Software developed
by **Benyamin Khodabandeh** under the **Greeni™ AI** team.

| ID | Area | Files | Change | Verification | Status |
|---|---|---|---|---|---|
| **R-25** | Version control | `.git` (new), `.gitattributes`, `.gitignore` | Initialised a Git repository on branch `main` and made the initial commit. `.gitattributes` normalises text to LF (CRLF for `.bat`/`.ps1`) and marks binaries. Verified with `git check-ignore` that `android/keystore*`, `android/keystore.properties`, `android/local.properties`, `release/`, `dist/`, `node_modules/`, `.cloud-attachments/` and `.freebuff/` are not tracked. | `git status`, `git ls-files` scanned for secrets (no keystore, properties, local paths, logs or binaries). | Implemented / verified |
| **R-26** | Licence and attribution | `LICENSE` (new), `THIRD_PARTY_NOTICES.md` (new), `package.json` | Added a proprietary `LICENSE` (all rights reserved, Benyamin Khodabandeh, Greeni™ AI). `THIRD_PARTY_NOTICES.md` covers React/Electron MIT, SIL OFL 1.1 fonts with the full OFL text, and Android components. `package.json` author/description/copyright updated with Greeni™ AI; repository/homepage/bugs fields added; `LICENSE` and notices added to electron-builder `extraResources`. | `npm run check` passes; `npm run dist:win` output includes the notice files. Licence is not legal advice. | Implemented / build-verified |
| **R-27** | UI attribution | `src/core/session.ts`, `src/App.tsx`, `src/ui/settings.tsx`, `src/mobile/LiveApp.tsx`, `src/mobile/device.tsx` | Attribution updated to “Developed by Benyamin Khodabandeh under the Greeni™ AI team” in settings, mobile about, and session metadata (`SOFTWARE.team`). Fixed the stale `v0.1.0` label in the browser simulator device tab to use `__APP_VERSION__`. | `npm run check` passes (typecheck, tests, build). UI not visually inspected in this pass. | Implemented / build-verified |
| **R-28** | CI, community files | `.github/workflows/ci.yml`, `CHANGELOG.md`, `SECURITY.md` | Added GitHub Actions CI: Node 22 job runs `npm run check`, Electron syntax checks and PowerShell parser checks; Android job installs JDK 17 + Android SDK, builds web assets and runs `./gradlew testDebugUnitTest`. Added `CHANGELOG.md` (1.0.0) and `SECURITY.md`. | Workflow YAML reviewed; **not executed on GitHub** (no remote). | Implemented / not run |
| **R-29** | Documentation | `README.md`, `docs/CONTRIBUTING.md`, `docs/licensing-inventory.md`, `docs/production-readiness-report.md`, `docs/release-checklist.md` | Updated README attribution, release-status wording (production APK now signed with the new keystore), licence section, CI section and document links. Repaired mojibake (double-encoded UTF-8) in the readiness report and release checklist. Recorded licence/notice status in the licensing inventory. | File review; `npm run check` passes. | Implemented |

Not done in this pass: no push, no GitHub remote, no release publication,
no reference-instrument validation, no Windows code signing. The verdict for
binary distribution remains **NOT READY** until the gates in
`release-checklist.md` close; the source tree itself is ready to push.
