# Release Checklist

**Product:** Vincent Display 1.0.0
**Checklist date:** 30 December 2026
**Current verdict:** **NOT READY** for public release

Use this checklist before any public distribution. Hard gates are not traded against a score. Checked items are evidence-backed for this tree at this time; unchecked items block release.

---

## 0. Current artifact record (local only — not approved for distribution)

| Artifact | Size (bytes) | Built (local, 30 Dec 2026) | SHA-256 | Signing state |
|---|---:|---|---|---|
| `release/Vincent-Display-1.0.0-portable.exe` | 93,163,336 | 23:22:06 | `AF8F9A28578A96B5A46DAF22E2351C325AB4FB4ACCC4FB90E76906C533C19C16` | **Unsigned** (electron-builder skipped signing); rebuilt after UI/CSP/mobile pass |
| `release/Vincent-Display-Android-1.0.0.apk` | 5,929,810 | 22:01:47 | `9BD2DADC998AFF7E49C8396C44E14BE4E738270CDAE3D6ACC694AE2E9C4BD51C` | Signed with **old exposed key** `CN=Benyamin Khodabandeh`, SHA-256 `e3c349ab…b58a0a9` — **do not distribute** |

These hashes identify the local test artifacts only. No Git repository exists, so there is no source commit hash binding them.

---

## 1. Gate A — Legal, licensing and provenance (owner action)

- [ ] Owner decides project licence and adds `LICENSE` (currently no licence file; `package.json` has `"license": "UNLICENSED"` and `"private": true`). **Blocked on owner.**
- [ ] Owner/legal resolves provenance of research/derived material: `(removed)/reference-material/` (third-party APK + reference output) and the `(removed)` notes; remove from publishable tree or obtain written clearance. **Blocked on owner/legal.** `reverse/` is gitignored, docs notes are not.
- [ ] Confirm authorship/licence of `build/icon.ico` and Android launcher mipmaps, or replace them with original/licensed assets. **Open.**
- [ ] Add third-party notices covering React/React DOM/Scheduler (MIT), Electron/Chromium/Node notices, AndroidX/Kotlin components, and SIL OFL 1.1 fonts with full licence text. **Open.**
- [ ] Verify notices are present inside the packaged Windows executable/asar and the APK. **Open.**
- [ ] Confirm no secrets, `android/keystore*`, `local.properties`, `reverse/`, tool directories or logs are included in any distribution. **Open until Git repository/publication flow exists.**

## 2. Gate B — Signing and credentials

- [ ] **Rotate the Android signing key.** Generate a new keystore outside the repo with new passwords, update secret storage (`android/keystore.properties` locally or CI secret/env vars), rebuild/re-sign, verify certificate fingerprint is **not** `e3c349ab…b58a0a9`. Treat old-key APKs as compromised. **Blocked on owner.** Do not delete the old keystore without authorisation.
- [ ] Remove/replace local `android/keystore.properties` containing the old password after rotation. **Open.**
- [ ] Acquire a Windows code-signing certificate and timestamping; sign the portable exe (and ideally PowerShell scripts); verify with `Get-AuthenticodeSignature`. **Blocked on certificate.**
- [ ] Verify `.gitignore` works once the tree is initialised in Git (`git check-ignore` on keystore, properties, `reverse/`, `dist/`, `release/`, `local.properties`). **Open (not a Git repo).**

## 3. Gate C — Build, test and artifact verification

- [x] `npm ci` / lockfile install works on Node 22.23.1. **Verified.**
- [x] `npm run check` (`typecheck` + Vitest tests + Vite build) passes. **Verified** — 166 tests, 6 files, 3.15 s test duration; typecheck/build exit 0.
- [x] `node --check electron/main.cjs` and `node --check electron/preload.cjs` pass. **Verified.**
- [x] PowerShell parse of `electron/color-profile.ps1` and `electron/display-anchor.ps1` → 0 errors. **Verified.**
- [x] Android JVM tests pass: `FrameStatsTest` 13 tests, 0 failures, 0 errors (local Gradle 8.11.1, offline). **Verified.**
- [ ] `android/gradlew.bat` bootstraps Gradle 8.11.1 on a clean machine (failed here with SSL/stream error downloading distribution). **Not verified.**
- [x] `assembleRelease` passes including `lintVitalRelease`; APK produced. **Verified (build only).**
- [x] Release manifest verified: no `debuggable` attribute; versionCode 2, versionName 1.0.0; permissions CAMERA + INTERNET. **Verified** via `aapt2 dump xmltree`.
- [x] Release signature validates with `apksigner verify --print-certs` (but by the exposed key — see Gate B). **Verified (signature/key status as noted).**
- [x] `npm run dist:win` builds `release/Vincent-Display-1.0.0-portable.exe`; electron-builder reports unsigned. **Verified (built, unsigned).**
- [ ] Reproducible build from a clean clone/checkout on a second machine; record hashes; build with signed configuration. **Open.**
- [ ] Android release built **after** key rotation and from the final reviewed tree, then hashed. **Blocked on rotation.**

## 4. Gate D — Hardware and measurement validation (blocked on hardware/reference)

- [ ] Install the rebuilt **release** APK on the Pixel 7a (previous real-device evidence used a debug build). Run capability/link/permission/read-back/dark checks. **Blocked: no phone/adb attached.**
- [ ] Run Level C end-to-end on the rebuilt APK + rebuilt portable exe: 40 patches, verify ramp guard save/identity/read-back/restore, additivity gate outcome, report save. **Blocked: no phone.**
- [ ] Run Level B end-to-end on the rebuilt APK + rebuilt portable exe: anchor read, 20 readings, gates, warnings; compare with earlier 30 Dec report for consistency (not absolute truth). **Blocked: no phone.**
- [ ] Test crash recovery: force-kill Electron during a patch session; next start restores gamma ramp and removes `ramp-guard-<id>.json`. **Not verified this pass (earlier evidence exists).**
- [ ] Repeat Level B/Level C on at least one non-Pixel RAW-capable phone and at least one other display (LCD/external) to validate compatibility claims. **Blocked: no second hardware.**
- [ ] Test multi-monitor targeting, 100–200 % DPI scaling, display hot-plug/ID change, 60 Hz+ panels, portrait, non-native modes. **Not verified.**
- [ ] Test Windows HDR and Auto Color Management states; app should warn/refuse rather than silently measure SDR-through-HDR. **Not verified (currently no HDR/ACM detection).**
- [ ] Reference colorimeter/spectroradiometer cross-check against the same display; document uncertainty. **Blocked: no reference instrument.** Required only if claims are ever expanded beyond Level C diagnostic / Level B estimate; not required to keep current labels.
- [ ] Launch packaged exe and complete an interactive UI pass (renderer screens, every control) — current evidence is boot log only. **Partially verified (boot only).**

## 5. Gate E — Product quality, security, accessibility and performance

- [ ] UI/DOM/Electron automated smoke tests (none exist). **Open.**
- [ ] Accessibility: keyboard-only pass, screen-reader names, contrast audit, reduced-motion check, custom titlebar review, 100–200 % scaling. **Not verified.**
- [ ] Performance baseline: live session duration, CPU/RAM, link reconnect/soak, large log behavior. **Not verified.**
- [ ] Add CSP to packaged HTML / Electron session headers and test production build under it. **Open (security backlog S-07).**
- [ ] Consider authenticated link handshake + strict schema validation + ephemeral port (security backlog S-06). **Open.**
- [ ] Add Windows code-signing and helper script signature verification. **Blocked on certificate.**
- [ ] Verify SmartScreen/antivirus behavior for signed package. **Open.**
- [ ] Add lint/format/coverage gates and CI (typecheck, tests, build, Gradle tests, package on tags). **Open.**
- [ ] Review localization/Unicode paths (non-ASCII user names/%TEMP% paths). **Not verified.**
- [ ] Confirm browser preview remains clearly simulated after any UI changes. **Verified in copy/static trace this pass; re-check after UI edits.**

## 6. Gate F — Documentation and release mechanics

- [x] README, architecture, measurement validation, compatibility matrix, feature/control matrix, security/privacy review, licensing inventory, remediation log, release checklist, contribution/build guide written for this tree. **Implemented (this pass).**
- [x] Production readiness report records verdict, scorecard, findings and evidence limits. **Implemented (this pass).**
- [ ] Re-score report after Gate A/B/D closures and update the verdict. **Open.**
- [ ] Bump versions consistently if not 1.0.0: `package.json`, Android `versionName`/`versionCode`; confirm `__APP_VERSION__` in build; update docs/CHANGELOG. **Not started (no CHANGELOG).**
- [ ] Produce final signed artifacts; compute SHA-256; archive build logs and test evidence. **Open.**
- [ ] Verify archive/package does not contain `reverse/`, keystore, properties, local SDK paths, tool dirs, logs, source maps/secrets. **Open.**
- [ ] Prepare release notes that state level limits, supported hardware, known gaps, licence and third-party notices. **Open.**
- [ ] Rollback/retirement plan for old signing key and old artifacts. **Open / owner action.**
- [ ] Publish only after explicit owner approval; this checklist does not authorise publish/push/release. **Required.**

---

## 7. Verdict rule

- **READY** requires every hard gate (A–D) and required release gate closed with recorded evidence and no open P0/P1 security or licensing findings.
- **READY WITH CAVEATS** is possible only when remaining gaps are minor, documented, and do not include an unresolved signing key, legal/provenance blocker, or unexercised final release artifact. The current tree does not meet this.
- **NOT READY** applies now: exposed signing key not rotated, Windows artifact unsigned, legal/provenance decision open, rebuilt APK not installed, no reference-instrument validation, no public licence/notices.

**Current verdict: NOT READY.**


---

## Addendum — 31 December 2026 (GitHub-ready pass)

- [x] Git repository initialised (`main`); tracked-file scan shows no keystore,
      `keystore.properties`, `local.properties`, logs or build output.
- [x] `LICENSE` (proprietary, Greeni™ AI attribution) and `THIRD_PARTY_NOTICES.md` added.
- [x] `CHANGELOG.md`, `SECURITY.md`, `.github/workflows/ci.yml` added.
- [x] `electron-builder` copies `LICENSE` and `THIRD_PARTY_NOTICES.md` into the package.
- [x] CI workflow written (not yet run on GitHub — no remote configured).
- [ ] Android APK notice screen — still open.
- [ ] Reference-instrument validation, Windows code signing, broad device testing — still open.

Binary distribution verdict remains **NOT READY**; source is ready to push.
