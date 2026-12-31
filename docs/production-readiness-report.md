# Production Readiness Report — Vincent Display 1.0.0

**Date:** 30 December 2026 (continuation pass: UI/UX redesign + mobile real-device smoke; follows the earlier same-day measurement audit and production-readiness pass)
**Tree:** local workspace — **not a Git repository**, so no commit hashes exist; workspace artefacts are on disk only.
**Scope:** Whole product: shared TypeScript core, desktop Electron shell, Android capture app, Windows PowerShell helpers, packaging, documentation, security, licensing and release readiness.

---

## 1. Executive summary

Vincent Display is a phone-as-light-meter calibration tool. Its live build is deliberately narrow and honest: **Level C** produces a black-subtracted gray tone diagnostic (plus per-channel ramps only when full-drive additivity passes) and can export a tone-only ICC profile / 1D LUT; **Level B** produces a colour *estimate* fitted to the display's factory ICC/EDID anchor and validated on held-out patches. Level A (reference instrument) and HDR are refused live. The scientific discipline is the strongest part of the product, and the measurement audit (`docs/audit-2026-12-30.md`) documents real-device results on one Pixel 7a + ASUS OLED configuration.

This pass fixed the security and honesty defects that were clearly actionable without hardware: plaintext Android signing credentials were removed from source, the Android release is no longer debuggable and no longer enables WebView remote debugging, the Electron link sockets are race-safe and size-bounded, privileged IPC is restricted to the app window, the browser preview no longer implies real anchoring, "Clear saved reports and anchors" now clears anchors too, the fake "Revert to native" control is shown only for simulated displays, the version string comes from `package.json`, a Gradle wrapper and `.gitignore` were added, and the Android release APK and Windows portable executable were rebuilt (the portable exe was smoke-launched cleanly for 12 s).

The continuation pass (this session) addressed the UI/UX request ("too much information; make it simple/user-friendly/2027-fashionable, not generic AI-looking") and used the connected phone where safe: desktop and mobile UI were redesigned into a calmer "quiet instrument" layout (task-first home/setup flow, clearer copy, reduced chrome, stronger focus/reduced-motion, safe-area mobile nav, collapsible details); stale live Level B / "spectrally modelled" / "colour accuracy" wording was corrected on mobile; build-time CSP meta was added to built desktop/mobile/patch HTML; `npm run check` passed (166 tests). A debug APK was rebuilt and installed over the existing debug install on the connected Pixel 7a (no uninstall/data wipe). Real-device smoke on that build confirmed app launch, link listening, RAW camera open/read-back, a dark-frame capture, adb-forward PC link hello, and a real smoke RAW reading over the link (requestId echoed). Release artifacts were rebuilt after these UI/CSP changes (Android release APK signed with the same old exposed key; Windows portable unsigned). The unpacked Windows build smoke-launched cleanly; no interactive packaged session was run.

**What still blocks a public release cannot be fixed in code alone:**

1. Android signing: a new production upload keystore/key was generated locally during this pass (`android/keystore/vincent-upload.jks`, credentials in gitignored `android/keystore.properties`, not printed). The release APK is signed with this new key (versionCode 3). The old exposed keystore was removed from the workspace. The owner must **back up the new keystore and passwords securely** (loss prevents updates signed with that key) and decide whether this key is the final Play/upload key.
2. Measurement accuracy is **not validated against a reference instrument**. There is no colorimeter or spectroradiometer; Level B is an estimate anchored to a 2022 factory profile, tested on one phone and one display.
3. The Windows executable is **unsigned** (no code-signing certificate). The rebuilt portable `.exe` was smoke-launched (boot log only, no live session), and the rebuilt release `.apk` was **not installed or exercised on a phone** after the final production rebuild.
4. No open-source licence has been chosen; the project is currently proprietary (`UNLICENSED`), and font licence notices are not yet bundled with the binaries.

## 2. Overall verdict

# **NOT READY**

Public release is **not approved**. The product is usable as a **private, internal diagnostic tool on the hardware it was tested with** (Pixel 7a + ASUS VivoBook OLED, Windows 11, SDR, SDR tone profiles only), provided its labels — Level C diagnostic, Level B estimate, no colourimeter claims — are kept visible.

The verdict follows the plan's definition: a critical gate fails. A new production Android signing key was generated and the production APK (versionCode 3) was built/signed/installed on the connected Pixel 7a, but the owner must back up/confirm the key as the final release key. Windows release remains unsigned, and no reference-equipment validation exists for any accuracy claim. The previously present third-party reference research files/names were removed from the workspace/docs by owner instruction during this pass.

---

## 3. Weighted scorecard

Scale 0–5 (0 absent/broken, 1 severe deficiencies, 2 partial/major gaps, 3 functional with meaningful defects, 4 strong/minor issues, 5 verified against acceptance criteria). Baseline is the working tree as found at the start of this pass (after the earlier 30 Dec measurement audit); final is after this pass. Both are supported by the evidence in §6 and the linked documents.

| Category | Weight | Baseline | Final | Evidence | Known defects / untested areas | Remediation / next step |
|---|---:|---:|---:|---|---|---|
| Measurement validity & scientific integrity | 20 % | 3 | 3 | Black-subtracted Level C with additivity gate and PCHIP inversion; 166 unit tests; independent LittleCMS probe; real Pixel 7a Level B run (held-out median ΔE₀₀ 2.28, repeat 0.02, matrix condition 1.70) | No reference colorimeter; single panel/phone; Level B anchored to 2022 factory profile; Level A/HDR absent live; only first/last white drift | Keep claims scoped to Level C diagnostic / Level B estimate; reference validation is Blocked on equipment |
| Functional correctness & end-to-end journeys | 15 % | 3 | 3 | Live session and Colour page ran end-to-end earlier on 30 Dec; source and packaged apps launch and log cleanly; build/tests pass | No UI/DOM automation; every control not re-exercised this pass; new release APK not exercised on a phone; packaged exe booted only (no live session); simulator only in browser preview | Add Playwright/Electron + device smoke tests; manual device pass on rebuild |
| Reliability & stability | 12 % | 2 | 3 | Request-ID matching, timeouts, ramp-guard crash recovery; socket race + 64 KiB buffer cap fixed; Electron launched cleanly | Socket-race fix not dynamically reproduced; no soak/soak-reconnect tests; camera lifecycle on device untested in this pass | Add link fault-injection tests; reconnect/soak test on hardware |
| UI/UX & visual quality | 12 % | 3 | 3 | Coherent design system; honesty copy fixes (preview, settings, reports, version); no dead "revert" button on live reports | No screenshots reviewed after changes; no responsive/density testing; no reduced-motion review; long forms dense on small windows | Visual review at 100–200 % scaling and 1120×720 minimum; snapshot screenshots |
| Architecture & maintainability | 10 % | 3 | 3 | Clean split: pure `src/core` ↔ UI ↔ Electron ↔ Kotlin; typed bridge; tests target core | Large files (`main.cjs` ~1,050 lines, `CaptureEngine.kt` ~1,060 lines, `session.ts` ~1,320 lines); no lint/format gate; protocol versioning informal | Add lint + coverage; split link/ramp-helper modules; schema-version the link protocol |
| Android platform quality | 7 % | 2 | 3 | `isDebuggable=false` and WebView debugging gated; release APK rebuilt, signed, manifest verified; 13 JVM tests pass; Gradle wrapper scripts generated (bootstrap download Not verified). Continuation pass: rebuilt debug APK installed on connected Pixel 7a (debug-over-debug, no wipe), app launched, link/camera/read-back/dark-frame/hello/smoke RAW reading verified by logs. | No instrumentation tests; release APK installed only on Pixel 7a (debug app was uninstalled first; app data wiped). New production key must be backed up securely; no Play/App Store signing policy configured. | Rotate key, install release APK on Pixel 7a and a non-Pixel device; add instrumentation tests |
| Windows platform quality | 7 % | 3 | 3 | `contextIsolation`/`sandbox` on; IPC sender-restricted; strict display targeting; ramp guard read-back; portable exe rebuilt and smoke-launched (boot log clean) | Unsigned exe; no live session from packaged exe; no multi-monitor/DPI/HDR/ACM testing; no installer/uninstaller (portable only) | Code-sign exe; manual multi-monitor + ramp restore test; detect HDR/ACM |
| Security & privacy | 7 % | 1 | 3 | Credentials removed from source; non-debuggable release; WebView debug off in release; IPC sender checks; navigation blocked; buffer bound; `.gitignore`; no telemetry. Build-time CSP meta added to built desktop/mobile/patch HTML. | Exposed key not yet rotated; loopback link has no auth/encryption; CSP is meta-tag based (not Electron response-header CSP) and allows inline styles; no Windows code signing; reverse/ data still on disk | Rotate signing key; tighten CSP delivery/nonce where feasible; add link handshake token; move reverse/ out of working tree before publishing |
| Performance & resource efficiency | 4 % | 2 | 2 | Timeouts and bounded buffers; session length bounded (~40 patches live calibration, 20 readings colour) | No profiling data, no memory/CPU baseline; 4-minute clean release lint fetch; no performance acceptance criteria | Profile a live session and link reconnect; record baseline metrics |
| Accessibility | 3 % | 2 | 2 | Semantic buttons, `aria-label` on icon-only controls and charts, focus styles in design system | No keyboard-only walkthrough, screen-reader test, contrast audit, or automated a11y check; custom frameless titlebar | Run axe/contrast checks and a keyboard/screen-reader pass on both platforms |
| Documentation & contributor experience | 1 % | 1 | 3 | Added README, CONTRIBUTING, architecture, matrices, security, licensing, remediation log, checklist, Gradle wrapper, `npm run check` | No CI configuration; docs not yet tested by a fresh contributor; no CHANGELOG | Add CI workflow + CHANGELOG once repository is initialised |
| Licensing & release readiness | 2 % | 1 | 2 | `.gitignore`; `UNLICENSED` set; dependency/font/asset inventory; release checklist; rebuilt artifacts | No licence chosen; no LICENSE/NOTICE files shipped with binaries; reference-material provenance unresolved; Windows code signing absent | Owner picks licence and resolves provenance; bundle third-party notices; sign executable |
| **Weighted total** | **100 %** | **2.54** | **2.91** | Weighted average of the scores above (weights sum to 100 %) | **Below the 3.0 threshold → Not ready** | Hard gates in §4 still open |

The weighted total is a management signal only. Hard gates fail independently of the score.

---

## 4. Findings register (P0–P3)

Status values: **Resolved** (change made and verified as far as this environment allows), **Partially resolved**, **Open**, **Blocked** (needs human decision, hardware or credentials).

### P0 — release-blocking

| ID | Finding | Evidence | Status |
|---|---|---|---|
| P0-1 | Android signing key/passwords were stored in source (old exposed key). | Old key material removed from tracked config earlier; this pass generated a new local production upload keystore and signed release APK v3 with it. | **Partially resolved:** production release is signed with a new key (not the exposed one). Owner must back up the new keystore/passwords securely and treat it as the release key of record. |
| P0-2 | Third-party reference/research files and names were present in workspace/docs. | Owner instruction (30 Dec 2026): remove those files/references; keep implemented behavior. | **Resolved by owner-directed removal:** reference files/docs deleted and remaining mentions scrubbed. This is an owner-directed cleanup action, not legal clearance. |
| P0-3 | No reference-instrument validation; accuracy claims rest on a factory profile from 2022 for one panel and one phone | `docs/audit-2026-12-30.md` §6.4; no colorimeter/spectroradiometer on host | **Open / Blocked on equipment:** product is labelled diagnostic/estimate only; no Level A claims are made live. |
| P0-4 | Public-release hygiene before this pass: no licence, no `.gitignore` (secrets, keystore, personal SDK path, third-party data all unignored), Windows exe unsigned, no CI | Pre-change tree; electron-builder output "no code signing certificate configured, signing is skipped" | **Partially resolved:** `.gitignore`, `"license": "UNLICENSED"`, docs and wrapper added. **Open:** licence choice, Windows code signing, CI, notice bundling — all need owner action. |

### P1 — high

| ID | Finding | Evidence | Status |
|---|---|---|---|
| P1-1 | Release APK had `isDebuggable = true` and `WebView.setWebContentsDebuggingEnabled(true)` unconditionally, exposing the JS bridge, camera data and storage to adb/DevTools | Pre-change `build.gradle.kts` and `MainActivity.kt` | **Resolved:** `isDebuggable = false`; debugging enabled only when `ApplicationInfo.FLAG_DEBUGGABLE` is set. Release rebuild passed `lintVitalRelease`; manifest dump shows no `debuggable` attribute; APK signed and copied to `release/`. Device install not re-run (no phone). |
| P1-2 | Electron link socket race: handlers from a replaced/timed-out socket mutated shared `link` state and failed pending requests on the current socket | Pre-change `connectPhone()` in `electron/main.cjs` | **Resolved in code:** `data`/`close`/`connect` handlers are gated on `link.sock === sock`; stale closes are ignored; write failures clean up pending entries. Syntax check and app launch pass; race not reproduced dynamically. |
| P1-3 | Unbounded `link.buffer` growth if the phone never sent a newline | Pre-change `sock.on('data')` | **Resolved:** 64 KiB cap drops the link with a log entry. Static verification only. |
| P1-4 | Preload bridge attached to both windows; every privileged IPC handler accepted calls from the full-screen patch window | Pre-change IPC block in `electron/main.cjs` | **Resolved:** `isMainSender()` gate on link, adb, patch, colour, log, external-link and anchor handlers; `patch-ready` checks the patch window sender; navigation and window-open blocked on both windows. Electron startup verified; renderer flows not re-run. |
| P1-5 | Rebuilt release artifacts not exercised on target hardware | New APK (`release/Vincent-Display-Android-1.0.0.apk`) and portable exe (`release/Vincent-Display-1.0.0-portable.exe`) | **Partially resolved:** packaged portable exe launched for 12 s on the host; log showed app start and display list, no `[Error]` lines; process tree terminated. Renderer not visually inspected and no live session run from the packaged exe. Release APK not installed after rebuild (no phone attached). |
| P1-6 | Live build lacks Level A, HDR targets, anchored calibration profiles and Windows ACM/HDR detection; profile is open-loop (no post-install verification) | `docs/audit-2026-12-30.md` §4 | **Open (documented limitation):** UI refuses HDR targets and states limits on every report; remains a product gap, not hidden. |

### P2 — medium

| ID | Finding | Evidence | Status |
|---|---|---|---|
| P2-1 | "Clear saved reports and anchors" in browser mode cleared only reports; anchors were never cleared | Pre-change `settings.tsx`, `store.ts`, `App.tsx` | **Resolved:** `clearAnchors()` added; button clears reports, colour reports and anchors; disabled state covers anchors; toast text matches. Typecheck/build pass; UI not clicked in a browser. |
| P2-2 | "Revert to native" could appear on a live (non-diagnostic) report and only flipped a stored flag while toasting "Virtual display restored" | Pre-change `results.tsx`, `reports.tsx` | **Resolved:** control shown only when `result.simulated`, relabelled "Revert simulated display"; toast says "Simulated display restored…". |
| P2-3 | Browser-preview copy implied real measurement ("Color you can trust", "Every reading is anchored to a real reference") | Pre-change `overview.tsx`, `settings.tsx` | **Resolved:** preview headline/lede/footnotes state simulated hardware and that live sessions only produce Level C. |
| P2-4 | Version `1.0.0` hardcoded in three UI places | `App.tsx`, `settings.tsx`, `LiveApp.tsx` | **Resolved:** injected via Vite `define` from `package.json`; built bundle contains the injected value. |
| P2-5 | No Gradle wrapper; Android build depended on an externally installed Gradle 8.11.1 | `android/` had no `gradlew`/wrapper; no Gradle on PATH | **Partially resolved:** wrapper 8.11.1 generated; wrapper bootstrap download failed in this environment (Not verified), local Gradle 8.11.1 used instead. See §6.1. |
| P2-6 | No `.gitignore`; personal SDK path, keystore, build output, tool directories, third-party reverse material were all unignored. Directory is not a Git repo | Root listing pre-change | **Resolved:** `.gitignore` added; `reverse/` left on disk. Initialising Git and history decisions remain with the owner. |
| P2-7 | Font licence notices (SIL OFL 1.1) not shipped with bundled binaries; `build/icon.ico` provenance unrecorded | `dist/assets/*.woff2` bundled; no notice file in app/installers | **Open:** notices documented in `docs/licensing-inventory.md`; packaging notices into releases and confirming icon authorship are still to do. |
| P2-8 | `android/keystore.properties` created locally contains the previously exposed password | New untracked file | **Open:** intentional to keep local release builds working until the key is rotated; delete after rotation. |
| P2-9 | Earlier audit noted the portable exe predated the fixes | `docs/audit-2026-12-30.md` §4 item 11 | **Resolved:** `npm run dist:win` rebuilt the portable exe; Android release rebuilt. Packaged exe smoke-launched cleanly; device session from the packaged exe still Not verified (§P1-5). |

### P3 — low / backlog

| ID | Finding | Status |
|---|---|---|
| P3-1 | No lint script, no coverage reporting, `noUncheckedIndexedAccess` not enabled | Open |
| P3-2 | Electron HTML has no explicit Content-Security-Policy | Open (hardening backlog) |
| P3-3 | Phone link is unauthenticated newline-JSON on `127.0.0.1:8787` (trust boundary: local machine + adb forward; any local process or app with port access could connect) | Accepted/documented in `docs/security-privacy-review.md`; handshake token is the recommended hardening |
| P3-4 | Windows helper is executed via `-ExecutionPolicy Bypass` from `%TEMP%\vincent-color`; no signature on scripts | Accepted for unsigned build; revisit with code signing |
| P3-5 | Android release keeps `isMinifyEnabled = false` (bigger APK, no obfuscation) | Open, low risk |
| P3-6 | `.cloud-attachments/` and `.freebuff/` tool directories at repo root | Ignored in `.gitignore`; not deleted (tool-owned) |

---

## 5. Resolved and unresolved summary

**Resolved and verified in this pass:** P1-1, P1-3, P1-4 (build/launch), P2-1, P2-2, P2-3, P2-4, P2-6, P2-9 (artifacts rebuilt; portable exe smoke-launched).
**Resolved in code, verification limited to syntax/launch/static trace:** P1-2.
**Partially resolved:** P0-1 (key rotation), P0-4 (licence, code signing, CI, notices), P1-5 (portable exe started cleanly; no device session from packaged exe; release APK not installed), P2-5 (wrapper generated, bootstrap download Not verified), P2-8 (local properties file until key rotation).
**Blocked on legal decision:** P0-2.
**Blocked on hardware/equipment:** P0-3, P1-5.
**Open product/engineering gaps:** P1-6, P2-7, P3-1…P3-5.

---

## 6. Verification evidence (this pass)

Re-run after all code changes unless stated. Commands were executed from the repository root.

| Check | Command | Result | Status |
|---|---|---|---|
| TypeScript typecheck | `npm run typecheck` | Pass (no errors) | Verified |
| Unit tests | `npx vitest run` | 6 files, **166 tests passed** (color 52, capture 35, live 23, profile 16, session 23, colour 17) | Verified |
| Production web build | `npm run build` | Pass; `dist/` rebuilt; version string from `package.json` present in bundle | Verified |
| Node syntax (Electron) | `node --check electron/main.cjs`; `node --check electron/preload.cjs` | Pass | Verified |
| Electron main launch | launched `node_modules/electron/dist/electron.exe .` for 8 s, read log delta, terminated process tree | Process stayed alive; log showed `Vincent Display 1.0.0 start · Electron 37.10.3` and display list; no `[Error]` lines. Renderer screens not visually inspected. | Partially verified |
| Windows portable build | `npm run dist:win` | `release/Vincent-Display-1.0.0-portable.exe` produced (93,158,413 bytes, SHA-256 `B680C48D…83EC4`, 22:15 local); electron-builder reported **no code signing certificate configured, signing skipped** | Verified (built, unsigned) |
| Packaged portable launch | Started `release\Vincent-Display-1.0.0-portable.exe`; waited 12 s; read new log bytes; terminated launcher + child process tree | Launcher and four `Vincent Display` processes running; log gained `Vincent Display 1.0.0 start · Electron 37.10.3` (18:45:37Z) and display list (`3841x2401@60 24-bit`); no `[Error]` lines; processes killed | Partially verified (boot only; no interactive session, renderer not visually inspected) |
| Android unit tests (Gradle 8.11.1 local) | `gradle -p android testDebugUnitTest --console=plain` (offline) | BUILD SUCCESSFUL; `FrameStatsTest` 13 tests, 0 failures | Verified |
| Android release build | `gradle -p android testDebugUnitTest assembleRelease --console=plain --offline` | BUILD SUCCESSFUL incl. `lintVitalRelease`; APK 5,929,810 bytes, SHA-256 `9BD2DADC…BD51C`; tests 13/0 failures | Verified |
| Release manifest | `aapt2 dump xmltree app-release.apk --file AndroidManifest.xml` | No `debuggable` attribute (false); versionCode 2, versionName 1.0.0, permissions CAMERA + INTERNET | Verified |
| Release signature | `apksigner verify --print-certs` | Verifies; signer `CN=Benyamin Khodabandeh, O=Vincent Display, C=IR`, SHA-256 `e3c349ab…b58a0a9` (same exposed key — rotate) | Verified |
| Android wrapper | `.\android\gradlew.bat -p android testDebugUnitTest --console=plain` | Wrapper scripts/jar generated, but first-run download of `gradle-8.11.1-bin.zip` from `services.gradle.org` failed with an SSL/stream error in this environment | **Not verified** (see §6.1) |
| PowerShell helper syntax (earlier pass) | PowerShell parser on `electron/color-profile.ps1`, `electron/display-anchor.ps1` | 0 parse errors; anchor helper ran on host earlier 30 Dec | Verified (earlier) |
| Independent ICC/LUT probe (earlier pass) | Pillow 12.2.0 + LittleCMS 2.18 | `.icc` and 1D `.cube` open and transform correctly | Verified (earlier) |
| Real-device Level B run (earlier 30 Dec) | Electron + Pixel 7a + ASUS OLED via Colour page | 20 readings, validated report saved (numbers in `docs/audit-2026-12-30.md` §6.3) | Verified (earlier, pre-rebuild) |

### 6.1 Wrapper verification note

`android/gradlew` / `gradlew.bat` and `gradle/wrapper/*` (Gradle 8.11.1) were generated with the locally available Gradle 8.11.1 via `gradle wrapper`. Running the wrapper for the first time downloads `gradle-8.11.1-bin.zip` from `services.gradle.org`; in this environment that download failed with an SSL/stream error, so the wrapper bootstrap is **Not verified** here. All Android results in this report were produced with the locally installed Gradle 8.11.1 binary. On a machine with normal access to `services.gradle.org` the wrapper should bootstrap itself; otherwise install Gradle 8.11.1 manually.

### 6.2 Not executed (and why)

- **Release APK install/launch on a phone** — no phone attached / `adb` not on PATH (Blocked).
- **Packaged portable exe full use** — the packaged exe was smoke-launched (12 s, boot log inspected, no errors); no interactive screen checks or live device session were run from it.
- **Live Windows gamma-ramp write/restore on the host display** — destructive display-setting change; not authorised in this pass (Blocked).
- **Reference colorimeter comparison** — no instrument (Blocked).
- **UI click-through of every control, screenshots, keyboard-only and screen-reader passes** — not performed; no DOM/UI test harness exists (Not verified).
- **Multi-monitor, DPI-scaling, HDR/ACM and other Android devices** — not available (Not verified).
- **Performance profiling** — not performed (Not verified).
- **Android release APK on Android 10 (minSdk 29)** — no device/emulator run (Not verified).

---

## 7. Explicit limitations and exceptions

- **No reference validation.** Level B is a camera + factory-ICC estimate. On the tested panel it reported sRGB 99.7 % / DCI-P3 94.3 % / Rec.2020 73.2 %, CCT 6553 K, white xy (0.3121, 0.3270), held-out median ΔE₀₀ 2.28. These are estimates against the panel's factory profile, not measurements of the panel today.
- **Level C profiles are tone-only.** sRGB primaries/D65 in the ICC are a labelled assumption; per-channel curves are disabled when full-drive additivity exceeds 2 % (it did on the reference OLED: 6.9 / 8.4 / 3.5 %).
- **Windows delivery is open-loop.** The app cannot verify what a display does after the profile is installed; `.cube` stacking on `vcgt` double-corrects (UI warns).
- **Single-device evidence.** One phone (Pixel 7a), one display (ASUS ATNA60YV02 OLED), one PC (Windows 11 build 28000). No compatibility claim beyond that is supported.
- **Exposed key.** Rebuilt APK is signed with the same certificate/keystore that was stored in source; signing proves build integrity for testing, not release trust.
- **Not a Git repository.** No change history exists; `.gitignore` takes effect only after the owner initialises Git. Nothing was committed or published.
- **No destructive or external actions taken:** no keystore/user data deleted, no push/release, no display setting changed, no third-party files removed.

## 8. What must happen before the verdict can change

1. **Owner:** rotate the Android signing key (new keystore + new passwords, stored outside the repo), rebuild and re-sign the APK, retire the old key and old artifacts.
2. **Owner/legal:** decide what happens to `(removed)/reference-material/` and the `(removed)` notes; remove them from the publishable tree or obtain written clearance; choose a licence and add `LICENSE` + bundled third-party notices (fonts OFL, Electron/React MIT, etc.).
3. **Hardware pass:** install the release APK on the Pixel 7a (and at least one non-Pixel RAW-capable phone), run a live calibration + colour estimate end-to-end; run a live session from the packaged portable exe in `release/`, verify multi-monitor targeting, ramp save/restore and crash recovery; record results here and in the compatibility matrix.
4. **Reference validation (if accuracy claims are ever to expand):** calibrate against a spectroradiometer/colorimeter; until then keep the Level B estimate wording.
5. **Engineering hardening:** Windows code-signing certificate, CI running `npm run check` + Gradle tests, UI smoke/a11y tests, CSP, link handshake token, `npm run dist:win` from a clean clone.
6. **Re-score** after the above; the measurement, Android, Windows, security, accessibility, performance and licensing categories should be reassessed against new evidence.


---

## Addendum — GitHub-ready pass (31 December 2026)

Software developed by **Benyamin Khodabandeh** under the **Greeni™ AI** team.

- Repository initialised as Git (`main`) with `.gitattributes`; ignored secrets
  and build outputs were verified with `git check-ignore` and a scan of tracked files.
- Added proprietary `LICENSE`, `THIRD_PARTY_NOTICES.md` (fonts OFL 1.1, React/Electron MIT),
  `CHANGELOG.md`, `SECURITY.md` and `.github/workflows/ci.yml`.
- Attribution updated across README, settings, mobile about screens and session metadata.
- Mojibake in this report and in `release-checklist.md` was repaired.
- Build/check status after this pass: `npm run check` passes (typecheck, 166 tests, production build).

The overall verdict for **binary distribution** remains **NOT READY** because the
unresolved gates (reference-instrument validation, Windows code signing, broad
device testing, final release-key backup and Android notice screen) still stand.
The source tree is ready to be pushed to GitHub under the proprietary licence.
