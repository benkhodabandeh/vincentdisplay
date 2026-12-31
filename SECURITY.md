# Security Policy

**Project:** Vincent Display 0.1.0 — developed by Benyamin Khodabandeh.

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
- The phone-to-PC link (newline-delimited JSON over TCP 8787, with UDP discovery on 8788).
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

- The phone link listens on all network interfaces (TCP 8787) so the PC can
  reach it over Wi-Fi or a phone hotspot. It has no authentication or
  encryption: anyone who can reach the phone on the same local network can talk
  to the app. Use it only on a trusted home/office Wi-Fi or your own phone
  hotspot, and press **Stop link** in the phone app when you are not measuring.
  The UDP discovery responder (port 8788) only answers small JSON probes with
  the phone's name and local addresses.
- The Windows app changes the display gamma ramp only while a live session is
  running, saves the previous ramp, and restores it afterwards (with crash
  recovery). The user must confirm before a profile is installed in Windows
  Color Management.
- No telemetry, accounts, analytics or network uploads exist. Camera frames
  stay on the phone; only small numeric patch readings cross the local network
  link.

## Data and privacy

- No account, telemetry, analytics or network upload. The only network call is
  the manual **Check for updates** button, which reads the latest release tag
  from GitHub.
- Reports, preferences and anchors stay in the app's local storage on the PC.
  Logs stay on the PC (`%APPDATA%\Vincent Display\logs\vincent.log`) and on the
  phone (`Android/data/com.benkhodabandeh.vincent/files/logs/vincent.log`).
- Camera frames stay on the phone. Only small numeric patch readings cross the
  local network link.
- Data leaves the device only when the user exports a report, ICC or `.cube`
  file, or copies the JSON to the clipboard.
- Known hardening gaps: the phone link is plain, unauthenticated JSON on the
  local network (TCP 8787, UDP discovery 8788); the Windows exe is unsigned;
  the PowerShell helpers run with `-ExecutionPolicy Bypass` from a temporary
  copy.
