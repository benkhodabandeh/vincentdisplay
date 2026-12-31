# Licensing and Asset Provenance Inventory

**Product:** Vincent Display 1.0.0
**Reviewed:** 30 December 2026

This is an engineering inventory of what is in the tree and what its package metadata declares. It is **not legal advice** and does not resolve the provenance questions marked **Blocked on owner/legal**.

---

## 1. Project licence status

| Item | Finding | Status |
|---|---|---|
| Root `LICENSE` / `THIRD_PARTY_NOTICES.md` | `LICENSE` added 31 Dec 2026: proprietary, all rights reserved by Benyamin Khodabandeh (Greeni™ AI). `THIRD_PARTY_NOTICES.md` lists React/Electron MIT, SIL OFL 1.1 fonts and Android components. | Added in the GitHub-ready pass |
| `package.json` | `"license": "UNLICENSED"`, `"private": true`, author `Benyamin Khodabandeh`. Added `"license": "UNLICENSED"` in this pass; this is the SPDX identifier for “no licence granted / all rights reserved”, not an open-source licence. | Documented |
| Project source (`src/`, `electron/`, `android/app/src/`, `build/` resources, docs authored by the project) | No grant of rights beyond the author's ownership; treat as proprietary/all rights reserved. | Documented |
| Distribution implication | The source is visible under `LICENSE` (all rights reserved); third parties have no rights to redistribute or modify the project code. An open-source licence remains an owner decision. | Documented |

The project does **not** claim to be open source, and nothing in this document should be read as granting a licence.

---

## 2. Runtime and bundled components

| Component | Version (lockfile) | Declared licence | How it ships | Notice obligations / status |
|---|---|---|---|---|
| React | 19.3.1 | MIT | Bundled into `dist/` (desktop and WebView) | MIT copyright/permission notice. Not yet bundled as a `NOTICE` file. |
| React DOM | 19.3.1 | MIT | Bundled into `dist/` | Same. |
| Scheduler (React transitive) | 0.28.0 | MIT | Bundled into `dist/` | Same. |
| Electron (framework + Chromium/Node) | 37.10.3 | MIT (Electron); Chromium/Node and bundled third-party components carry their own notices | Packaged into the portable exe | Electron's `LICENSE.electron.txt` and `LICENSES.chromium.html` carry third-party notices. Their presence in the packaged portable exe was **not verified**; must be bundled/checked before public release. |
| Inter variable font (`@fontsource-variable/inter`) | 5.3.2 | **OFL-1.1** | `dist/assets/inter-*.woff2` in desktop build and Android WebView assets | SIL Open Font License 1.1; copyright 2016 The Inter Project Authors (https://github.com/rsms/inter). Must ship licence/notice with binary distribution; can be bundled as a notice file. Font itself may not be sold by itself; reserved font name rules apply if modified. |
| JetBrains Mono (`@fontsource-variable/jetbrains-mono`) | 5.3.1 | **OFL-1.1** | `dist/assets/jetbrains-mono-*.woff2` | Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono). Same OFL terms. |
| Instrument Serif (`@fontsource/instrument-serif`) | 5.3.1 | **OFL-1.1** | `dist/assets/instrument-serif-*.woff2` | Copyright 2022 The Instrument Serif Project Authors (https://github.com/Instrument/instrument-serif). Same OFL terms. |
| App icon `build/icon.ico` | 6,112 bytes | Unrecorded | Windows exe icon | **Open:** no author/source/licence record in the tree. Must be confirmed by owner or replaced with an original/licensed asset. |
| UI icons/charts (`src/ui/icons.tsx`, `charts.tsx`) | — | Project code (inline SVG paths) | Bundled UI | Recorded as project-authored inline glyphs; no external image files found. |
| `android/app/src/main/res/mipmap-*` launcher icons | — | Unrecorded in inventory | APK launcher icon | **Open:** confirm provenance/authorship (likely generated from project icon; not documented). |
| `electron/color-profile.ps1`, `display-anchor.ps1` | — | Project code | Packaged into app and extracted to temp at runtime | Same project licence status. |
| Kotlin/Android runtime libraries (AndroidX WebKit, Kotlin stdlib, etc.) | Resolved by Gradle | Apache-2.0 / MIT / BSD-style (per upstream) | APK | **Not yet inventoried into a notice file.** Gradle dependency licences should be enumerated before distribution. |

**Embedded HTML/CSS/JS assets**: no third-party scripts, analytics, CDNs, remote images or web fonts are loaded at runtime; fonts are bundled local files. No external network requests from the UI were found.

---

## 3. Build and development dependencies

All top-level build/dev dependencies in `package.json` (versions as resolved in `package-lock.json`):

| Package | Version | Licence (package metadata) |
|---|---|---|
| TypeScript | 5.9.3 | Apache-2.0 |
| Vite | 6.4.6 | MIT |
| Vitest | 3.2.7 | MIT |
| `@vitejs/plugin-react` | 4.7.0 | MIT |
| electron-builder | 26.18.0 | MIT |
| `cross-env` | 7.0.3 | MIT |
| `@types/react` | 19.3.4 | MIT |
| `@types/react-dom` | 19.3.0 | MIT |
| `@fontsource-variable/inter` | 5.3.2 | OFL-1.1 (font data; package metadata) |
| `@fontsource-variable/jetbrains-mono` | 5.3.1 | OFL-1.1 |
| `@fontsource/instrument-serif` | 5.3.1 | OFL-1.1 |
| electron | 37.10.3 | MIT |
| react / react-dom | 19.3.1 | MIT |

### Lockfile-wide metadata tally

`package-lock.json` (lockfileVersion 3) contains **468 package entries with licence metadata and 0 missing**. Counts of declared identifiers:

| Declared licence | Entries |
|---|---:|
| MIT | 380 |
| ISC | 44 |
| BSD-3-Clause | 10 |
| Apache-2.0 | 9 |
| BlueOak-1.0.0 | 9 |
| BSD-2-Clause | 6 |
| OFL-1.1 | 3 |
| Python-2.0 | 1 |
| CC-BY-4.0 | 1 |
| WTFPL OR ISC | 1 |
| WTFPL | 1 |
| 0BSD | 1 |
| (MIT OR CC0-1.0) | 1 |
| (WTFPL OR MIT) | 1 |

This tally includes build-time tooling and platform-specific optional packages that are not all shipped in the final executable. It is metadata aggregation, not a legal review. copyleft licences (e.g. GPL/AGPL/LGPL) were not reported in the metadata; `electron-builder`/`app-builder-bin` and Electron's Chromium/Node binaries carry large third-party notice files that must be checked in the packaged artifact.

**No vendored third-party JS source** was found in `src/`, `electron/` or `android/app/src/main/java/`. **No datasets** are bundled or referenced by the application; simulator data is generated in code.

---

## 4. Fonts and asset provenance details

| Font | Files shipped | Licence text in package | Copyright |
|---|---|---|---|
| Inter Variable | `node_modules/@fontsource-variable/inter/files/inter-latin-*-normal.woff2` → `dist/assets/` | `node_modules/@fontsource-variable/inter/LICENSE` (SIL OFL 1.1) | Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter) |
| JetBrains Mono Variable | `node_modules/@fontsource-variable/jetbrains-mono/files/...` → `dist/assets/` | `.../LICENSE` (SIL OFL 1.1) | Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono) |
| Instrument Serif | `node_modules/@fontsource/instrument-serif/files/...` → `dist/assets/` | `.../LICENSE` (SIL OFL 1.1) | Copyright 2022 The Instrument Serif Project Authors (https://github.com/Instrument/instrument-serif) |

SIL OFL 1.1 permits bundling/redistribution with software provided the copyright notice and licence are included and the font is not sold by itself. `THIRD_PARTY_NOTICES.md` (added 31 Dec 2026) contains the notices and the full OFL text, and electron-builder copies `LICENSE` and `THIRD_PARTY_NOTICES.md` into the packaged app as extra resources. The Android APK does not yet bundle a notice screen.

No photographic, stock, or generated raster assets were found in `src/` or `build/` besides `build/icon.ico`; the launcher mipmaps in the Android resources were not traced to a source file.

---

## 5. Research / referenceing material (publication blocker)

| Item | What it is | Ownership / licence | Status |
|---|---|---|---|
| `(removed)/reference-material/camera-colorimeter-2.6.3.4.2.apk` and extracted folders | Third-party reference-material APK and reference output | © reference-material / respective owners; no licence from them in this tree | **Do not publish.** Gitignored in `.gitignore`; still on disk; not deleted (destructive action requiring owner decision). |
| `docs/reference-material.md`, `docs/reference-material-reference.md`, `docs/reference-material-android.md` | Project notes describing what was learned by examining/decompiling reference-material software; include function names, constants and “adopted” design choices | Notes authored by project, but derivative of third-party software analysis | **Blocked on owner/legal:** not gitignored; review before publishing repository or docs. |
| `docs/vincent-display-brief.md` §7 | Lists ideas adopted from reference-material | Project document referencing the research | Review alongside the reference-material notes before publication. |
| Implementation choices attributed in project docs | Centre-circle reading area radius 0.15 × half-short-side; RAW request flags (post-RAW boost 100, aberration off, AWB lock, linear tonemap); per-channel vcgt/ICC layout; one-press Windows install idea | Implemented in project code; docs say “adopted” from reference reference-material behaviour | **Legal/provenance decision required** before public distribution. An agent cannot grant clearance or rewrite history. |

**No files in `reverse/` were deleted or modified, and no reference code was copied into `src/`, `electron/` or `android/` in this pass.**

---

## 6. Secrets and credential material (not IP, but must not ship)

| File | Status | Action |
|---|---|---|
| `android/keystore/vincent-release.jks` | Signing keystore, previously referenced with plaintext passwords in source | Treat as compromised; rotate key; do not distribute; do not commit. Gitignored. |
| `android/keystore.properties` | Locally created untracked file with old credentials so local release builds continue to work | Replace with new key credentials after rotation, or delete. Gitignored. |
| `android/local.properties` | Contains local SDK path | Gitignored; do not distribute. |
| `.cloud-attachments/`, `.freebuff/` | Tool state directories at repo root | Gitignored; not part of product; do not publish. |

---

## 7. Release notice checklist

Before any public distribution:

- [ ] Owner selects and adds a project `LICENSE` (or explicitly keeps proprietary terms and states redistribution terms).
- [ ] Owner/legal resolves `(removed)/reference-material/` and the reference-material notes; remove them from the publishable tree if required.
- [ ] Confirm authorship/licence of `build/icon.ico` and Android launcher mipmaps, or replace them.
- [ ] Add a bundled `THIRD_PARTY_NOTICES` file covering React/React DOM/Scheduler (MIT), Electron/Chromium/Node notices, AndroidX/Kotlin (from Gradle dependencies), and SIL OFL 1.1 fonts + full licence text.
- [ ] Verify notices are actually present inside the packaged Windows executable/asar and APK.
- [ ] Verify no keystore, `keystore.properties`, `local.properties`, `reverse/`, `.cloud-attachments/`, `.freebuff/`, logs or build caches are included in any source/binary distribution.
- [ ] Confirm Windows and Android build artifacts are produced from a reviewed commit/clean tree and record SHA-256 hashes.
