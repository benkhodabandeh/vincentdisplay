# Security and Privacy Review

**Product:** Vincent Display 1.0.0
**Reviewed:** 30 December 2026
**Method:** source trace of the Electron main/preload/helper code, Android manifest/Kotlin/WebView code, link protocol, Gradle signing/build logic, built APK manifest and signature inspection, and static review of data flows. No penetration test was performed. Dynamic claims are limited to what is listed in §6.

---

## 1. Executive summary

The app is local-only and has no telemetry, accounts, analytics or cloud upload. Its most important security properties are that the renderer is sandboxed, the Android WebView is locked to local assets, and the phone link stays on loopback through USB/adb.

Two release-blocking security issues remained unresolved on this tree:

1. **Android release signing key and passwords were exposed in source.** The credentials were moved to a gitignored file/environment variables, but the key itself was previously stored in the repository and has been reused for the rebuilt APK. It must be treated as compromised and **rotated by the owner** before any public distribution.
2. **The Windows executable is unsigned**, and the project has no code-signing or release pipeline. This is a supply-chain authenticity risk, not a code vulnerability.

A third release blocker is non-code: `(removed)/reference-material/` still contains a third-party APK and reference third-party code on disk. It is now gitignored, but publication/legal clearance is an owner decision.

**Security verdict:** **NOT READY** for public release while the exposed signing key has not been rotated and the Windows artifact is unsigned. For private local use on the tested hardware, the code-level hardening in this pass removes the clear privilege and link-state defects listed below.

---

## 2. Assets and data inventory

| Asset / data | Where it lives | Sensitivity | Notes |
|---|---|---|---|
| Phone RAW frame statistics (mean, noise, flags, exposure, ISO, colour correction metadata) | In memory on phone/PC; copied into report JSON and logs | Low–medium (measurement proof; device metadata) | No image files or raw frames are stored; preview JPEG is streamed to the phone UI for framing only. |
| Capability metadata (phone model, OS build, camera IDs, lens, RAW sizes, ISO/exposure ranges, hardware level) | Phone UI; `hello` message; report JSON/logs | Low (device fingerprinting metadata) | Logs/reports stay local unless the user exports them. |
| Display records (label, resolution, refresh, scale, bounds, EDID/panel name, candidate ICC profiles) | PC memory/logs; anchors in desktop `localStorage` | Low–medium (hardware identifiers) | Anchor discovery is read-only; up to 24 candidate ICCs / 6 MB returned to renderer and parsed. |
| Calibration reports (Level C and Level B JSON) | Desktop `localStorage` (newest 15 each) and optional user-exported files | Low–medium | User can clear reports in Settings; exports are user-controlled files in Downloads. |
| Phone preferences / UI state | Android WebView DOM storage | Low | Cleared via Android app storage. |
| Desktop preferences/anchors | Desktop `localStorage` keys `vincent.prefs.v1`, `vincent.anchors.v1` | Low | Anchors were previously never cleared; fixed to clear in preview Settings (and covered by disabled state). |
| Logs | `%APPDATA%\Vincent Display\logs\vincent.log` (PC); `/sdcard/Android/data/com.benkhodabandeh.vincent/files/logs/vincent.log` (phone) | Low–medium | Include device/display details and session readings; PC log rotates at 2 MB; logs are not cleared by the Settings data button. |
| Gamma ramp backup and recovery markers | `%APPDATA%\Vincent Display\ramp-guard-<id>.json` and `%TEMP%\vincent-color\session-ramp-*.bin` | Low (display ramp data) | Needed for crash recovery; removed after verified restore; stale files may remain if a display disappears. |
| Android signing keystore and passwords | `android/keystore/vincent-release.jks` (on disk) and now-gitignored `android/keystore.properties` | **Critical** | Previously in source/build config. Rotation required. Never commit or share. |
| `(removed)/reference-material/` | Local folder only | **Legal/provenance high** | Third-party APK + reference code; not owned by this project; now gitignored; must not be published. |
| Tool state (`.cloud-attachments/`, `.freebuff/`) | Repo root | Low/local | Added to `.gitignore`; not deleted (tool-owned). |

**Not collected:** contacts, location, microphone, photos/files, accounts, analytics IDs, telemetry, crash uploads. The Android app requests `CAMERA` and `INTERNET` only; `INTERNET` is needed for the local TCP loopback link server/WebView origin (verify in manifest inspection below).

---

## 3. Trust boundaries and threat model

| Boundary | Attacker / risk | Impact if abused | Controls |
|---|---|---|---|
| **Internet → desktop renderer** | Malicious web content, navigation, injected link | Renderer code execution beyond sandbox, IPC abuse | No remote content loaded; `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`; navigation and new windows blocked on both windows; external links only via validated `http(s)` URLs opened in OS browser. **No explicit CSP yet.** |
| **Desktop renderer ↔ main process** | Compromised renderer or patch page calling privileged IPC | Start/stop capture, display ICC/ramp changes, arbitrary link traffic, file/log path access | Preload exposes narrow API; all privileged `ipcMain.handle` channels now check `isMainSender(event)`; only main window may call them. Patch window may only send `vincent:patch-ready`, checked against `patchWin.webContents`. Context isolation + sandbox. |
| **Phone ↔ PC link (TCP 8787 over adb forward)** | Any local process on PC or any app on phone able to connect to loopback port; spoofed phone/PC; malformed input | Injected/false readings, session disruption, protocol state confusion | Loopback only + USB debugging/adb forward; single client; exact `requestId` + `patchId` matching; numeric validation; 25 s/5 s timeouts; 64 KiB receive-buffer cap with disconnect; stale-socket guards; retries bounded. **No authentication, encryption, or peer attestation.** |
| **PC → Windows PowerShell helpers** | Tampered helper scripts/temp files, argument injection, display mis-targeting | Apply ICC/gamma ramp to the wrong display or malicious script execution with user rights | Scripts are copied from `app.asar` to `%TEMP%\vincent-color` before each run; launched with `execFile`/`execFileSync` (no shell interpolation of user strings); display lookup requires explicit centre and no primary fallback; ICC header validated in main before installing; helpers run as normal user (elevation only if system scope needed). Scripts are unsigned and use `-ExecutionPolicy Bypass`. |
| **Android WebView ↔ native bridge** | Malicious page content or injected JS calling `@JavascriptInterface` | Camera open, measurement, link control, logs | WebView loads only `https://appassets.androidplatform.net/assets/www/mobile.html` via `WebViewAssetLoader`; `allowFileAccess=false`, `allowContentAccess=false`; no cleartext; `addJavascriptInterface` bridge validates parameters and busy/requestId rules; release build is non-debuggable and WebView remote debugging is enabled only when `FLAG_DEBUGGABLE` is set. |
| **Android app ↔ other apps/OS** | Other apps reading logs/files, backup extraction, adb debugging | Information disclosure or control | `allowBackup="false"`; no exported services/receivers beyond main launcher activity; release `isDebuggable=false`; logs in app-specific external files directory (still readable where storage permissions/adb allow); camera permission runtime-requested; `INTERNET` permission required for loopback `ServerSocket`. |
| **Build/release supply chain** | Secret leakage, stale/unsigned artifacts, compromised dependencies | Key compromise, trojanized builds, legal exposure | `.gitignore` added for secrets/build outputs/local SDK path/`reverse/`; signing config reads gitignored properties or env vars; package-lock present. **Open:** key rotation, Windows code signing, bundled third-party notices, CI, no pinned hashes for downloaded Gradle wrapper; wrapper bootstrap failed in this environment. |
| **Local filesystem / exports** | Other local users or malware reading reports/logs | Measurement/device metadata disclosure | User-profile `%APPDATA%` and app private/external files locations; no world-writable shared paths except user temp for helper scripts/ramp backups. Exported reports go to the user's Downloads folder by explicit action. |
| **Research material on disk** | Accidental commit/publication of `(removed)/reference-material/` or derivative notes | Copyright/licensing/legal risk | `reverse/` gitignored; docs warn; **no deletion or legal clearance yet**. `(removed)` are not gitignored. |

---

## 4. Security controls verified or implemented in this pass

| Control | Status | Evidence |
|---|---|---|
| Android signing credentials removed from `build.gradle.kts`; read from gitignored `android/keystore.properties` or `VINCENT_KEYSTORE_*` env vars; unsigned release if absent | **Implemented and build-verified** | `assembleRelease` succeeded using local `keystore.properties`; source no longer contains password literals/key path. Rotation still required. |
| Release `isDebuggable = false` | **Implemented and build-verified** | Release APK manifest dump showed no `debuggable` attribute; build passed `lintVitalRelease`. |
| WebView remote debugging gated on `FLAG_DEBUGGABLE` | **Implemented and build-verified** | `MainActivity.kt`; release manifest non-debuggable. Device runtime check on release APK not done. |
| Root `.gitignore` for secrets/build outputs/SDK path/research/tool state | **Implemented** | `.gitignore` written; directory is not a Git repo yet, so ignore rules are only prospective. |
| Electron link stale-socket race fixed | **Implemented in code; static/syntax verified** | `link.sock === sock` guards on `data`/`connect`/`close`; stale close no longer fails pending requests of a newer socket. |
| Electron link buffer bound | **Implemented in code; static verified** | `MAX_LINK_BUFFER_CHARS = 64 * 1024`; overflow drops socket and logs. |
| Write error handling on link | **Implemented in code; static verified** | `try/catch` around `sock.write` in measure/end. |
| Patch window privilege isolation | **Implemented; static + launch verified** | All privileged IPC gated by `isMainSender`; patch-ready sender checked; patch navigation/window-open denied. |
| External-link handler restricts URLs | **Implemented; static verified** | Only `http:`/`https:` opened via `shell.openExternal`; caller must be main window. |
| CSP | **Partially implemented** | Build-time CSP meta is injected into built `index.html`, `mobile.html`, and `patch.html` (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'`). Not delivered as an Electron response header; `style-src` still allows inline styles (patch inline style / React style props). |
| Link authentication | **Not implemented (accepted while USB/local trust holds)** | Unauthenticated newline JSON on loopback. Recommended hardening in §7. |
| Windows code signing | **Not implemented** | electron-builder reported no certificate configured, signing skipped. |
| PowerShell script signing | **Not implemented** | Helpers run with `-ExecutionPolicy Bypass`. |
| Android minify/R8 | **Not implemented** | `isMinifyEnabled = false`; low risk, larger APK. |

---

## 5. Findings register

Status values: **Resolved**, **Partially resolved**, **Open**, **Blocked** (owner/hardware decision), **Accepted** (documented residual risk).

| ID | Severity | Finding | Evidence / impact | Status |
|---|---|---|---|---|
| S-01 | **Critical** | Android release keystore and passwords were stored in plaintext in source (`android/app/build.gradle.kts`, `android/keystore/vincent-release.jks`). | Pre-change source. Rebuilt APK is still signed by the same certificate (`CN=Benyamin Khodabandeh, O=Vincent Display, C=IR`, SHA-256 `e3c349ab…b58a0a9`). Anyone with the old material can sign updates that Android would accept as the same app. | **Partially resolved / Blocked on owner:** moved to gitignored `android/keystore.properties` + env vars; local file created to keep builds working. **Rotate key, rebuild, retire old artifacts, delete local old password file.** No keystore deleted without authorisation. |
| S-02 | **High** | Release APK was debuggable and WebView remote debugging was always enabled. | Pre-change `isDebuggable = true` and unconditional `setWebContentsDebuggingEnabled(true)` expose JS bridge/camera data/storage over adb/DevTools. | **Resolved (code + build):** `isDebuggable = false`; debugging gated on `FLAG_DEBUGGABLE`; release manifest verified no `debuggable`; device runtime not re-tested. |
| S-03 | **High** | Preload/preload bridge allowed privileged IPC from the patch window as well as main window; no sender validation. | Pre-change `main.cjs` IPC handlers. A compromised full-screen patch page could open/close patches, run adb, drive the link, install ICC profiles or read anchors. | **Resolved (code + launch):** `isMainSender(event)` on privileged handlers; patch window may only send `patch-ready` (sender checked); navigation/new windows blocked. No dynamic exploit test. |
| S-04 | **Medium** | Link client shared mutable state across replaced/timed-out sockets; stale close/data could corrupt current session. | Pre-change `connectPhone()`. | **Resolved (code/static):** handlers gated on `link.sock === sock`; stale closes ignored; write failures clean pending entries. Not dynamically reproduced. |
| S-05 | **Medium** | Unbounded receive buffer in PC link client. | Pre-change `sock.on('data')`; a malicious/broken peer could grow memory without sending newline. | **Resolved (code/static):** 64 KiB cap drops socket. |
| S-06 | **Medium** | Phone link has no authentication/encryption; loopback is reachable by local processes/apps. | Link protocol in `electron/main.cjs`, `LinkServer.kt`. A local process on either side could spoof readings or disrupt sessions; no secrets are exposed over the link. | **Accepted / Open hardening:** local USB/adb trust boundary documented; recommend handshake token + strict schema validation and a non-fixed port. |
| S-07 | **Medium** | Content-Security-Policy was missing in packaged HTML pages. | Build-time CSP meta now injected into built desktop/mobile/patch HTML (see A§2.1). Still not an Electron response header; inline styles remain allowed. | **Partially resolved:** verify packaged/runtime behavior under CSP; consider response-header CSP and tightening/removing inline-style allowance where feasible. |
| S-08 | **Medium** | Windows portable exe unsigned; PowerShell helpers unsigned and run with `-ExecutionPolicy Bypass` from temp. | electron-builder log "no code signing certificate configured, signing is skipped"; helper invocation flags in `main.cjs`. Users cannot verify publisher; AV/SmartScreen friction; local temp tampering surface. | **Blocked on certificate / Accepted for private use:** code-sign exe and scripts; consider hardening temp directory ACLs. |
| S-09 | **Medium** | Exposed legacy keystore remains on disk and local `android/keystore.properties` contains the compromised password. | `android/keystore/vincent-release.jks`, `android/keystore.properties`. | **Open / Blocked on owner:** intentional until rotation so release builds work; delete/rotate after new key is provisioned. |
| S-10 | **Low** | Android release not minified/obfuscated. | `isMinifyEnabled = false`. | **Open (backlog):** low risk, consider R8 after testing. |
| S-11 | **Low** | Logs may contain device identifiers/measurement metadata and are not cleared from the Settings data button. | Log path/code; Settings only clears reports/anchors. | **Accepted/documented:** logs stay local and rotate; user can delete manually. Consider redacting serial-like values and adding log clearing. |
| S-12 | **Low** | Reports/anchors live in browser `localStorage` without encryption. | `store.ts`; any local process/user with profile access could read them. | **Accepted:** non-secret measurement data; OS user account boundary. |
| S-13 | **Low** | No Git repository/CI; `.gitignore` is not yet enforced by version control. | Workspace is not a Git repo. | **Open:** initialise repository under owner control and verify `git status --ignored` before publishing. |
| S-14 | **High (legal)** | Third-party APK and reference source materials in `(removed)/reference-material/`; notes acknowledge adopting design details. | `reverse/`; `(removed)`; brief §7. | **Blocked on owner/legal:** gitignored, not deleted, not cleared for publication. |

---

## 6. Verification evidence (security-relevant)

| Check | Result | Status |
|---|---|---|
| `node --check electron/main.cjs`; `node --check electron/preload.cjs` | Pass after edits | Verified |
| Source Electron launch (8 s) and packaged portable exe launch (12 s) | App started, display list logged, no `[Error]` lines; killed process tree | Partially verified (boot only) |
| Release APK manifest via `aapt2 dump xmltree … AndroidManifest.xml` | versionCode 2, versionName 1.0.0, compileSdk 35, permissions CAMERA + INTERNET; no `debuggable` attribute | Verified |
| Release APK signature via `apksigner verify --print-certs` | Valid signature by `CN=Benyamin Khodabandeh, O=Vincent Display, C=IR`, SHA-256 `e3c349ab…b58a0a9` (old exposed key — rotate) | Verified (signature valid; key compromised) |
| Android release build with `lintVitalRelease` | BUILD SUCCESSFUL; APK 5,929,810 bytes | Verified |
| Android manifest source | `allowBackup="false"`; main activity exported; no other exported components observed | Verified (static) |
| WebView settings | JS + DOM storage on; file/content access off; asset loader HTTPS origin; debugging gated on debuggable | Verified (static) |
| Electron BrowserWindow options | `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` on main and patch windows | Verified (static) |
| IPC handlers | All privileged handlers gated; `patch-ready` checks patch window sender | Verified (static) |
| PowerShell helper parse | 0 syntax errors (earlier pass) | Verified (earlier) |
| Dynamic exploit/penetration test, fuzzing of link, CSP check, AV/SmartScreen, Windows code-signature check | Not performed / not present | Not verified |
| Release APK on a physical phone | Not installed (no phone attached) | Blocked |

---

## 7. Recommended hardening (priority order)

1. **Rotate the Android signing key now.** Generate a new keystore outside the repository with new strong passwords, store credentials in a secret manager/CI secret or local gitignored file, rebuild/re-sign, and verify the certificate SHA-256 differs from `e3c349ab…b58a0a9`. Treat any APK signed with the old key as compromised. Remove the old keystore and old `keystore.properties` after rotation with owner approval.
2. **Code-sign the Windows executable and helper scripts** with an Authenticode certificate + timestamping; add signature verification to the release checklist. Until then, label releases as unsigned/private.
3. **Tighten CSP delivery**: move CSP to Electron response headers where practical, and reduce/remove `'unsafe-inline'` for styles if the patch/React style paths can be made compatible.
4. **Add link authentication and schema validation.** Example: PC generates a random session token, exchanges it via `hello`/`hello-ack` over the adb tunnel, rejects messages without it; validate every field and type before use; consider an ephemeral forwarded port instead of fixed 8787.
5. **Resolve legal/provenance items before any publication:** remove `reverse/` from the publishable tree, decide whether `(removed)` can be published, choose a project licence, bundle third-party notices (OFL fonts, MIT/Apache/BSD/ISC dependencies, Electron/Chromium notices), confirm icon provenance.
6. **Check Android backup/exported components and minify after rotation**; add instrumentation tests for the WebView bridge and link server.
7. **Avoid logging free-form sensitive data**; add a "Clear logs" option or document manual deletion; cap log tail robustly.
8. **Initialise Git under owner control**, verify `.gitignore` (`git check-ignore`) for keystore, properties, `reverse/`, build outputs and local SDK paths, and add CI that runs `npm run check` and Gradle tests.

---

## 8. Privacy assessment

| Principle | Assessment |
|---|---|
| Data minimisation | Good: no account, no telemetry, no image/RAW storage, only statistics/capabilities/logs needed for measurement and diagnosis. |
| Purpose limitation | Data stays on PC/phone for measurement, reports and logs; exports only on explicit user action. |
| User control / deletion | Reports and colour reports bounded (15 each) and clearable in Settings; anchors clearable in preview (fixed). Logs and exported files are not cleared by the app button — manual deletion needed. Android app data can be cleared via OS settings. |
| Transparency | README, Settings and reports state local-only storage and measurement limits; no hidden network uploads found. |
| Security of storage | Local user-profile files and WebView storage; not encrypted at rest; acceptable for non-secret calibration data but not for sensitive environments. Keystore exposure is a separate critical release issue. |
| Third-party sharing | None by the app. Exported reports and logs may contain device model/OS/display identifiers — warn users before sharing publicly. |

**No privacy regulation compliance claim (GDPR/CCPA/etc.) is made**; that requires an owner/legal review of the actual distribution and data handling context.
