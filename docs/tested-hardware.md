# Tested hardware and requirements

Vincent Display has been exercised on one complete setup. Everything else
below is a requirement or an untested area. Please share results for other
phones and displays through the **Hardware report** issue template.

## Tested setup

| Part | Configuration |
|---|---|
| PC | Windows 11 x64 laptop, ASUS VivoBook Pro 16X OLED (N7600PC) |
| Display under test | Built-in ATNA60YV02-0 OLED, 3840 × 2400, 60 Hz, SDR, 225 % Windows scaling |
| Display anchor | Factory ICC profile `ASUS_VivoBook_Pro_16X_OLED_N7600PC_ATNA60YV02_0_19-09-2022.icm` with matching EDID |
| Phone | Google Pixel 7a, Android 17 (SDK 37) |
| Phone camera | Back camera 0, hardware level FULL, `RAW_SENSOR` + `MANUAL_SENSOR`, 10-bit RGGB, 4624 × 3472 |
| Link | Wi-Fi / phone hotspot, TCP 8787 with UDP discovery 8788, bridge protocol 1.3.0 (the 0.1.0 release used a USB cable and `adb forward` with bridge 1.2.0) |
| Build tools | Node 22, JDK 21, Gradle 8.11.1, Android SDK platform 35 / build-tools 35.0.0 |

What ran on this setup:

- **Level B colour estimate** — 20 readings, saved report, all trust gates
  shown. Result was trusted on this pair (held-out median chroma ΔE₀₀ 2.28).
  This is a camera + factory-profile estimate, not a reference measurement.
- **Level C tone diagnostic** — full-drive additivity failed on this OLED
  (white was 3.5–8.4 % below the sum of the primaries), so the app fell back
  to the gray curve for all channels, as designed. Tone curve, profile export
  and Windows Color Management install/restore were exercised on this PC.
- **Desktop app** — built portable exe launches and lists the display.
  Synthetic gamma-ramp guard (save, identity, read-back, restore) works on
  this PC; a forced-kill recovery test was run during development.
- **Android app** — release APK installed on the Pixel 7a; link, checks,
  Meter, Device and Settings tabs checked on the phone.

## Requirements

| Platform | Requirement |
|---|---|
| Windows desktop | Windows 10 or 11 x64. PowerShell 5.1 is used for the Windows Color Management and EDID/ICC helpers. |
| Android phone | Android 10+ (minSdk 29), built against Android 15 (SDK 35). The back camera must expose `RAW_SENSOR` and `MANUAL_SENSOR`. Phones without both are refused before any reading. |
| Browser preview | Any modern browser. It is a simulator and never touches real hardware. |
| Build | Node.js ≥ 20, npm, JDK 17+, Android SDK platform 35 and build-tools 35.0.0 for the APK. |
| Network | Phone and PC on the same Wi-Fi network, or the PC connected to the phone's mobile hotspot. No USB cable, USB debugging, `adb` or phone settings are required. |

## Not tested yet

Do not assume these work:

- Other RAW-capable phones, other camera hardware layers, 12-bit RAW or
  non-RGGB colour filters; Android 10–16; battery saver or screen-off during
  long sessions; guest or captive-portal Wi-Fi networks that isolate clients,
  corporate VPNs, and phones with several active network interfaces.
- External monitors, LCD/IPS and Mini-LED panels, TVs; multi-monitor or
  mixed-DPI setups; display hot-plug or display ID changes; portrait
  orientation; refresh rates other than 60 Hz.
- Windows HDR and Windows 11 Auto Color Management. HDR targets are refused
  in live sessions, and the app does not detect HDR/ACM being on, so an SDR
  reading on a display in HDR mode can be wrong.
- Windows 10 specifically (built and run on Windows 11), Windows on ARM, and
  non-English Windows or non-ASCII user names and paths.
- Unsigned Windows exe behaviour under SmartScreen and antivirus.
- Accessibility: keyboard-only use, screen readers, high-contrast themes and
  reduced motion.
- Anything needing a reference instrument: absolute accuracy, ΔE, nits, white
  point and gamut claims are not traceable to a colorimeter or
  spectroradiometer.

## Adding a tested setup

Open a **Hardware report** issue with:

1. Phone model, Android version and camera details from the Device tab.
2. Display model, panel type, resolution, connection and HDR state.
3. Mode tested (Level C, Level B or both) and the gate results shown.
4. What worked, what failed, and the warnings you saw.

Please remove personal data and secrets from logs and screenshots first.
