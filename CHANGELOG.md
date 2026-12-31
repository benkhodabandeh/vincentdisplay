# Changelog

All notable changes to Vincent Display are recorded in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] — 2026-12-31

First public source release of Vincent Display, developed by Benyamin
Khodabandeh under the Greeni™ AI team.

### Product

- **Level C diagnostic session** — black-subtracted gray tone curve and
  per-channel ramps (per-channel only when full-drive additivity passes,
  ≤ 2 %), with tone-only profile export (ICC v2.1 + 16-bit `vcgt`, 1D `.cube`).
- **Level B colour estimate** — fits the phone camera to the display's factory
  ICC/EDID anchor, checks held-out patches and repeatability, and reports white
  point, CCT, primaries and gamut as an estimate with warnings. Not a
  colorimeter measurement.
- **Android capture app** — Kotlin + Camera2 RAW capture, WebView UI, USB link
  on `127.0.0.1:8787` forwarded by `adb forward`, bridge protocol 1.2.0.
- **Windows desktop app** — Electron shell with full-screen patch window,
  phone link client, PowerShell helpers for Windows Color Management and
  EDID/ICC anchor discovery, portable x64 packaging.
- **Browser preview** — deterministic simulator for the UI and pipeline. It
  does not measure real hardware.
- Level A (reference instrument) and HDR targets are refused in live sessions.

### Security and reliability

- Android release builds are not debuggable; WebView remote debugging is
  debug-only.
- Release signing credentials are read from gitignored `keystore.properties` or
  environment variables, never from source.
- Electron IPC is sender-restricted, the patch window is navigation-isolated,
  the phone link has bounded buffers and stale-socket guards, and the built
  pages carry a Content-Security-Policy meta tag.
- Crash recovery for the saved Windows gamma ramp.
- No telemetry, accounts or network uploads.

### Repository and docs

- The before/after split preview in the profile panel now uses a photorealistic
  film-style picture (two classic cars by a mountain lake) with tone steps and
  colour bars, embedded as a data URL so the canvas stays readable in Electron.
- Redesigned README with banner, badges, screenshots, a Mermaid data-flow
  diagram and GitHub issue templates (bug report, hardware report).
- Added project `LICENSE` (proprietary, all rights reserved), the Greeni™ AI
  attribution, and `THIRD_PARTY_NOTICES.md`.
- Added GitHub Actions CI (`npm run check` + Android JVM tests).
- Added README, contributing guide, architecture map, measurement validation,
  compatibility matrix, feature/control matrix, security review, licensing
  inventory, production-readiness report, remediation log and release
  checklist.

### Known limitations

- Measurement accuracy is not validated against a reference instrument; the
  product uses one tested phone and one tested display.
- The Windows executable is unsigned.
- No installer or auto-update; portable executable only.
- UI automation, accessibility and multi-monitor/HDR tests are not implemented.

[0.1.0]: https://github.com/benkhodabandeh/vincentdisplay/releases/tag/v0.1.0
