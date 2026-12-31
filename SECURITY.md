# Security Policy

**Project:** Vincent Display 1.0.0 — developed by Benyamin Khodabandeh under the Greeni™ AI team.

## Reporting a vulnerability

Report security issues privately by email to **benyaminkhodabandeh@gmail.com**.

Please include:

- A short description of the issue and its impact.
- Steps to reproduce, or a proof of concept.
- Affected version and platform (Windows desktop, Android app, or the phone link).

Do not open a public issue for a vulnerability. You will get a reply as soon as
possible, usually within 7 days.

## Scope

In scope:

- The Electron desktop app (`electron/`), including the preload bridge and IPC.
- The Android capture app (`android/`), including the WebView JS bridge.
- The phone-to-PC link (newline-delimited JSON over `127.0.0.1:8787`).
- The shared core (`src/core/`) and the built web pages (`src/ui/`, `src/mobile/`).
- Profile, ICC and `.cube` export and Windows colour-profile helpers.

Out of scope:

- Physical attacks on the phone or the PC.
- Vulnerabilities in third-party dependencies that are already fixed upstream
  (report them upstream, but tell us too).
- The app is a diagnostic tool, not a reference instrument. A measurement that
  is wrong because the setup is poor (glare, bad alignment, unsupported phone)
  is a correctness issue, not a security issue. Report it as a normal issue.

## Known trust boundaries

- The phone link listens on localhost only and has no authentication or
  encryption. Any local process that can reach `127.0.0.1:8787` can talk to the
  phone app. Do not expose the port to a network.
- The Windows app changes the display gamma ramp only while a live session is
  running, saves the previous ramp, and restores it afterwards (with crash
  recovery). The user must confirm before a profile is installed in Windows
  Color Management.
- No telemetry, accounts, analytics or network uploads exist. Camera frames
  stay on the phone; only small numeric patch readings cross the USB link.

See [`docs/security-privacy-review.md`](docs/security-privacy-review.md) for the
full threat model and findings.
