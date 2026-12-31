# Changelog

All notable changes to Vincent Display are recorded in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- **Phone link is now Wi-Fi / hotspot** — the phone listens on all interfaces
  on port 8787 and answers LAN discovery on UDP 8788. The PC finds the phone
  automatically, or connects to the address shown in the phone app. No USB
  cable, no USB debugging and no `adb` are needed. Bridge protocol 1.3.0
  (compatible with 1.x).
- **First-launch tutorial** — a five-slide onboarding guide explains how to
  connect the phone, place it, run a measurement and save the result. Replay
  it any time from Settings.
- **Animated placement guide** — the placement illustration now animates the
  phone moving into position, aligning the back camera with the screen centre
  and showing the 5–15 cm distance.
- **Guided calibration setup** — the long scrolling setup page is now a
  four-step wizard (Display → Phone → Place → Output) with Back/Next,
  a sticky session summary and a direct Start button.
- **Guided calibration result** — the saved-calibration page is now a
  four-step flow (Result → Format → Apply → Check) with verified profile
  status, format switching without re-measuring, one-press Windows install
  and direct verification.
- **In-app tips** — short dismissible guidance cards appear on Home, each
  setup step and each result step after the first-launch tutorial. Dismissed
  tips can be restored from Settings.
- **Simpler wording** — plain-language steps on Home, Calibration and the
  Android app, with technical details tucked into collapsible sections.
- Removed all previous team branding and attribution. Vincent Display is
  developed by Benyamin Khodabandeh.

### Fixed

- **ICC profiles now visibly correct the display** — the exported `vcgt` tag
  used a malformed tag header and offset, so Windows stored the profile but
  ignored its tone curves. The tag now follows the ICC `vcgt` layout, and the
  Windows colour helper reads and validates the saved curve when applying or
  restoring a profile and loads it immediately.

## [0.1.0] — 2026-12-31

First public source release of Vincent Display, developed by Benyamin
Khodabandeh.

### Product

- **Level C diagnostic session** — black-subtracted gray tone curve and
  per-channel ramps (per-channel only when full-drive additivity passes,
  ≤ 2 %), with tone-only profile export (ICC v2.1 + 16-bit `vcgt`, 1D `.cube`).
- **Level B colour estimate** — fits the phone camera to the display's factory
  ICC/EDID anchor, checks held-out patches and repeatability, and reports white
  point, CCT, primaries and gamut as an estimate with warnings. Not a
  colorimeter measurement.
- **Android capture app** — Kotlin + Camera2 RAW capture, WebView UI, bridge
  protocol 1.2.0. (The 0.1.0 link used a USB cable and `adb forward`; it has
  since been replaced by the Wi-Fi / hotspot link above.)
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
- Added project `LICENSE` (proprietary, all rights reserved), copyright
  attribution, and `THIRD_PARTY_NOTICES.md`.
- Added GitHub Actions CI (`npm run check` + Android JVM tests).
- Added README, contributing guide, architecture overview, measurement
  validation and tested-hardware notes.

### Known limitations

- Measurement accuracy is not validated against a reference instrument; the
  product uses one tested phone and one tested display.
- The Windows executable is unsigned.
- No installer or auto-update; portable executable only.
- UI automation, accessibility and multi-monitor/HDR tests are not implemented.

[0.1.0]: https://github.com/benkhodabandeh/vincentdisplay/releases/tag/v0.1.0
