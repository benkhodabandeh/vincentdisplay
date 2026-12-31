# Measurement Validation

**Product:** Vincent Display 1.0.0
**Reviewed:** 30 December 2026 (production-readiness pass)
**Evidence base:** static trace of `src/core/`, `electron/`, and `android/app/src/main/java/`; the 166-test Vitest suite; 13 Kotlin `FrameStats` tests; the independent Pillow/LittleCMS probe recorded in [`audit-2026-12-30.md`](audit-2026-12-30.md); and one real-device Level B session on a Pixel 7a + ASUS ATNA60YV02 OLED, also recorded there.

This document describes what the measurement pipeline does, what each output may claim, and what has and has not been validated. It does not upgrade any estimate into a measurement.

---

## 1. Status summary

| Capability | What it produces | Status | Basis |
|---|---|---|---|
| **Live Level C tone diagnostic** | Black-subtracted gray tone curve, per-channel ramps if additivity passes, tone-only ICC / 1D `.cube` profile | **Partially verified** | Core maths and profile export covered by automated tests + independent LittleCMS probe. Earlier real-device live sessions exist, but the rebuilt APK and portable exe were not run on a phone/display in this pass. |
| **Live Level B colour estimate** | Factory-ICC/EDID-anchored camera estimate of white point, CCT, primaries, gamut coverage, grays, validation gates | **Partially verified** | Automated tests + one full real-device session on 30 Dec 2026; **not** validated against a reference instrument and not tested on a second phone or panel. |
| **Level A reference-anchored calibration** | Absolute ΔE, cd/m², gamut, white point against a reference instrument | **Not applicable to live build / Not implemented** | Refused in live sessions; simulator only. No reference instrument exists on this project. |
| **HDR10 / HLG live targets** | HDR tone targets | **Not applicable to live build / Not implemented** | Refused in live sessions; marked “Not in this build”. |
| **Browser preview** | Simulated displays, camera, anchors and levels A/B/C | **Verified as a simulator only** | Deterministic `simulator.ts` / `session.ts`; must never be cited as hardware evidence. |
| **Reference-instrument accuracy** | Traceable absolute uncertainty | **Blocked** | No colorimeter, spectroradiometer or calibration reference available. |

Status terms follow the plan: **Verified**, **Partially verified**, **Not verified**, **Not applicable**, **Blocked**.

---

## 2. Trust levels and claims in the shipped app

The product brief describes three trust levels. The live build implements only two paths, and the second is narrower than the brief's original “spectrally modelled” wording:

| Level | Live build behaviour | Allowed claims | Forbidden claims |
|---|---|---|---|
| **Level C** — Unanchored diagnostic | Live `Calibrate` page. Gray tone + per-channel ramps when additivity passes. Exports a tone profile. | Relative gray tone; per-channel tone shape **only** when the 2 % additivity gate passes; profile export built from those curves. | ΔE, cd/m², white point, gamut, absolute colour, HDR accuracy, certification. |
| **Level B — camera + factory-profile estimate** | Live `Colour` page. Fits the phone camera to the display's own factory ICC/EDID anchor. | An **estimate** of white point/CCT, primaries, coverage and gray neutrality, with held-out error, repeatability, anchor source and warnings. | “True” or certified display colour today; separating panel drift from camera error; calling the luminance figure a measurement. |
| **Level A** — Reference-anchored | Refused live. | Nothing live. | Any live claim. |
| **HDR** | Refused live. | Nothing live. | Any live HDR claim. |

Every live report carries its level label; the UI is required to keep the estimate/diagnostic wording visible.

---

## 3. End-to-end measurement chain

```
Display under test                         Android phone                         Windows PC
──────────────────                         ─────────────                         ──────────
full-screen patch  ──light──►  RAW_SENSOR + MANUAL_SENSOR  ──USB/ADB──►  link client (127.0.0.1:8787)
(identity Windows ramp          AE/AWB off, ISO fixed,                   pending requestId + timeout
 while measuring)               per-frame read-back                      black subtraction, gates,
                                centre-circle Bayer stats,                solve, report
                                multi-frame mean/noise                    └─► ICC / vcgt / .cube
```

Windows gamma ramp is saved by `electron/color-profile.ps1`, set to identity and read back before the patch window can open. If that fails, the session is refused rather than measuring through Windows' calibration.

### 3.1 Capture and RAW statistics (Android)

- **Camera:** back-facing physical camera exposing `RAW_SENSOR` + `MANUAL_SENSOR`; a phone without both is rejected before measurement.
- **Request (`CaptureEngine.kt`):** `TEMPLATE_MANUAL`, AE off, AWB off, AF off, OIS off, noise reduction/edge/hot-pixel off, `BLACK_LEVEL_LOCK`, post-RAW boost 100 (when supported), aberration off, linear tonemap curve (when supported). ISO is fixed (reference Pixel 7a: 45, the minimum).
- **Read-back contract:** every frame checks applied exposure, ISO and AE mode. Exposure tolerance is `max(0.1 ms, 1 %)`; ISO tolerance is ±`max(1, 5 %)`; AE mode must be `OFF`. A mismatch fails the patch with `READBACK_MISMATCH`. Late results are ignored up to 12; two settle frames are dropped after the first matching result.
- **Reading area:** centre circle, `windowFraction` = diameter / short side; default 0.15 (about 53 000 full 2×2 Bayer quads on the 4624 × 3472 reference RAW).
- **Per-quad statistics (`FrameStats.kt`):** separate trimmed means for each Bayer position (2 % trim each end when large enough), fractional dynamic black level, normalisation `(mean − black) / (white − black)`, CFA mapping to R/G1/G2/B, clip share counted at or above white level. G is the mean of G1 and G2.
- **Frames per patch:** 8 in both live sessions; mean of frame means (trimmed when n ≥ 6), `stdErrorPct`, `noisePct`, flags (`clipped` > 0.05 %, `near-floor`, `noisy` > 1 %). `temperatureC = −1` because Camera2 does not expose it.
- **Image preview:** JPEG preview is framed for placement only and is never used for a reading.

**Not done on the phone in the live path:** exposure-sweep offset model, refresh/flicker quantisation of exposure, mandatory ambient-light measurement, tilt/placement measurement, and dark-frame offset tracking beyond the single black patch. The simulated Checks page models flicker/linearity/ambient checks, but those checks are **simulator only**; the live Checks tab runs capability, PC link, permission, camera read-back and an optional dark-frame noise check.

### 3.2 Link and matching

- Newline-delimited JSON over TCP `127.0.0.1:8787`, forwarded by `adb forward tcp:8787 tcp:8787`; bridge protocol major version 1 (tested with phone bridge 1.2.0).
- Every PC `measure` attempt has a unique `requestId` and `patchId`; a reply is accepted only when both match the current pending attempt and passes numeric validation. Each attempt has a 25 s timeout; `end` has a 5 s matching timeout. The PC receive buffer is capped at 64 KiB.
- The link is unauthenticated; see [`security-privacy-review.md`](security-privacy-review.md).

### 3.3 Level C maths

**Patch pattern (`buildLivePattern`):** 40 patches — 15 grays at 100, 90, 80, 75, 70, 60, 50, 40, 30, 25, 20, 15, 10, 5, 0 %; 8 drive levels per channel (15, 30, 45, 50, 60, 75, 90, 100 %) for R, then G, then B (24 patches); final drift white (1 patch).

**Exposure:** PC-controlled, AE off, target peak 0.45, 4–250 ms, 8 frames/patch, 320 ms settle, up to 4 retries. Clipped readings are never accepted: lower exposure and retry. Dark readings retry higher while exposure can rise. Accepted white peak predicts the next patch exposure. Retryable link errors consume an attempt.

**Signals:** camera luminance proxy `0.25·R + 0.6·G + 0.15·B`; rate = mean / exposure (ms).

**Gray tone:** black-subtracted relative luminance
`rel = (lumRate(patch) − blackRate) / (whiteRate − blackRate)`,
with black clamped to ≤ 0.5 × white. `devPct = (rel − targetRel) × 100`. Target is the chosen SDR target's tone curve (`sRGB` piecewise, pure gamma, or BT.1886 with Lw = 1, Lb = 0). `measuredGamma` is a no-intercept log–log slope for `0.1 ≤ v < 1`.

**Per-channel tone:** for each display channel, use the camera channel with the strongest full-drive response; black-subtracted `rel` normalised to that channel's own full drive. A channel is reliable only when the full-drive patch is strong and unclipped (camera mean 0.01–0.9), at least 4 points exist, at least 3 points are above floor, and gamma is 0.5–4.5. Channel balance at 50 % is relative to each channel's own full drive (camera crosstalk cancels in the ratio).

**Full-drive additivity gate:** solve `W = a_R·R + a_G·G + a_B·B` from the full-drive white and primary rates using `additivityFromFullDrives()`; require positive coefficients, rebuild self-check, and max deviation ≤ **2 %**. If the gate fails or is unavailable, per-channel curves are not used; all channels fall back to the gray curve and the report says so.

**Warnings/gates:** white drift > 3 % warns; mean noise > 2 % warns; rejected responses warn; weak/incomplete channel warns. Level C reports set white point, nits and coverage to null/zero and leave anchored gates unassessed.

### 3.4 Level C profile and exports

- **Curve fit:** monotone cubic PCHIP (Fritsch–Carlson slopes) through sorted measured knots; white normalised to 1; curve inversion by bisection. No overshoot beyond measured knots.
- **Profile builder:** `buildLevelCProfile()` independently re-checks the additivity gate (`passed === true`, 3 positive finite `a`, finite `devPct ≤ min(reported limit, 2.0 %)`), so a tampered report cannot loosen the gate. It distinguishes measured from used channels and records the fallback reason.
- **ICC:** v2.1.0, class `mntr`, RGB/XYZ, 1024-entry target TRC, three 256-entry 16-bit `vcgt` tables, `desc` and `cprt` limits text. sRGB primaries and D65 are **assumed and labelled**, not measured; wider-gamut target primaries are never written. ASCII folding keeps ΔE/²/γ readable as dE/2/gamma.
- **1D `.cube`:** default 4096 entries, header warns not to stack the `.cube` on ICC `vcgt`/Windows calibration. Legacy 3D writer remains in code/tests for apps that want it.
- **Windows application:** `color-profile.ps1 -Action set` installs the ICC, associates it with the explicitly targeted display, makes it default, and applies/reads back the ramp only if the profile became default. Restore returns the previous default. No post-install verification pass exists; the delivery loop is open-loop.

### 3.5 Level B colour estimate

**Anchor (`electron/display-anchor.ps1` + `src/core/display-anchor.ts`):** read-only enumeration of Windows display EDIDs and associated ICC profiles, bounded to 24 files / 6 MB. Decodes EDID including FE/FC panel descriptors, decodes ICC and undoes `chad` (Bradford D50 ↔ D65) to recover native primaries, reads the `lumi` tag for factory white luminance. Rejects printer/non-monitor profiles and app-generated tone-only profiles so Vincent's own Level C profile cannot become its anchor. Falls back to nominal EDID primaries with an explicit warning when no suitable ICC exists.

**Patches (`COLOUR_PATCHES`):** white, red, green, blue (fit anchors), then yellow, cyan, magenta, gray 75/50/25 % (held-out checks). Two full passes = 20 readings; 8 RAW frames per reading; 420 ms settle; 0.08–250 ms exposure; up to 8 attempts; target peak 0.70. Near-zero frames fail after two attempts with a wake/placement message.

**Fit:** 3×3 least-squares camera-rate → XYZ matrix fitted on the four anchor patches under the additive anchor model (white-normalised). Grays are compared by chromaticity only because luminance is the tone curve's job. Reported outputs: white xy, CCT, Δu′v′ from D65, white chroma ΔE₀₀ vs anchor, repeat ΔE₀₀, primaries vs anchor, gamut coverage for sRGB/DCI-P3/Rec.2020, grays, anchor source, fit matrix, per-patch table, warnings, and a factory-matrix cross-check. Factory matrices from Camera2 are never used in reported numbers.

**Trust gates (`COLOUR_GATES`):**

| Gate | Limit |
|---|---:|
| Primary-rate matrix conditioning (pivot ratio) | ≤ 60 |
| Held-out patches present | ≥ 4 |
| Median held-out chroma ΔE₀₀ | ≤ 5 |
| Worst held-out chroma ΔE₀₀ | ≤ 12 |
| Median repeat chroma ΔE₀₀ | ≤ 2 |
| Camera factory matrix agreement (cross-check/warning only) | xy distance ≤ 0.02 |

If any trust gate fails, the report is still shown for review but marked **not validated**, with reasons.

**White luminance:** `measured relative Y × anchor factory lumi`. If the anchor has no `lumi` tag, luminance is null. This is an estimate tied to the factory profile, not a measured cd/m².

### 3.6 Units, assumptions and references

**Units:** RAW means and rates are dimensionless fractions of full scale (rate = fraction per millisecond); display drive signals are 0–1; time in milliseconds (ms); white luminance in cd/m² (estimate only); CCT in kelvin (K); chromaticity in CIE xy; colour differences in CIEDE2000 (ΔE₀₀); gamut coverage in percent of the standard triangle; gate thresholds in percent or ΔE₀₀ as labelled.

**Core assumptions:** camera response is linear in exposure over the used range and normalised frames are comparable after black subtraction; the camera is stable during a patch (AWB/AE fixed, read-back enforced); patch light is the only light entering the centre circle (dark room, no reflections, phone screen facing away); the black patch represents camera/sensor offset for the session; Level B additionally assumes the four anchor colours map additively from display primaries and that the factory ICC/EDID describes the panel's native primaries. Each assumption is a possible error source if violated (§5).

| Topic | Reference / source pointer |
|---|---|
| sRGB transfer function | IEC 61966-2-1 sRGB; implemented in `src/core/color.ts` / `targets.ts`, covered by `color.test.ts` |
| BT.1886 EOTF (γ 2.4, Lw = 1, Lb = 0) | ITU-R BT.1886; `live.ts`, `targets.ts` |
| Wide-gamut/HDR primaries and PQ/HLG maths | ITU-R BT.2020 / BT.2100 definitions in `color.ts` — simulator/tests only; HDR refused live |
| CIEDE2000 and CIE xy/XYZ/Lab conversions | CIE colour-difference/colorimetry definitions; `src/core/color.ts`, `color.test.ts` |
| ICC profile structure | ICC v2 matrix/TRC with `vcgt` extension written by `src/core/profile.ts`; independently opened with Pillow/LittleCMS (audit §3) |
| Display anchor (EDID + factory ICC) | `electron/display-anchor.ps1`, `src/core/display-anchor.ts`; audit §6.2 |
| Live capture protocol | `docs/audit-2026-12-30.md` §6; `android/.../CaptureEngine.kt`, `FrameStats.kt` |

---

## 4. Validation method and evidence

**Reference equipment used:** none. No colorimeter, spectroradiometer, or calibrated reference display is available. Validation therefore consists of automated numerical tests, independent ICC/LUT parsing, and a single real phone + factory-anchored panel comparison. This is sufficient to test implementation consistency and gate behaviour, **not** to establish absolute accuracy.

### 4.1 Automated evidence (this pass)

| Check | Result | Status |
|---|---|---|
| `npm run typecheck` | Pass | Verified |
| `npx vitest run` | 6 files, **166 tests passed**: `live` 23, `profile` 16, `session` 23, `color` 52, `capture` 35, `colour` 17 | Verified |
| `npm run build` | Pass; `dist/` rebuilt | Verified |
| Android JVM tests (local Gradle 8.11.1) | `FrameStatsTest`: **13 tests, 0 failures** | Verified |
| Android release build | `assembleRelease` + `lintVitalRelease` pass; signed APK produced | Verified (build only) |
| Android wrapper bootstrap | `.\\gradlew.bat` download of Gradle 8.11.1 failed with SSL/stream error in this environment | Not verified (environment network) |
| `node --check electron/main.cjs`, `preload.cjs` | Pass | Verified |
| PowerShell syntax parse | 0 errors on `electron/*.ps1` (earlier pass) | Verified (earlier) |

### 4.2 Independent ICC / `.cube` probe (earlier pass, recorded in audit §3)

Using Pillow 12.2.0 + LittleCMS 2.18 on simulated Level C profiles (`lumen-27-ips`, `aurora-42-woled`):

- `.icc` opens; version 2.1, class `mntr`, RGB/XYZ, declared size matches file; required tags present.
- D50 `wtpt` = 0.9642 / 1.0000 / 0.8249; colorants are D50-adapted assumed sRGB.
- `desc` / `cprt` contain honest limits; the additivity-failing WOLED profile is described as `Level C gray tone (channel curves unused)`.
- `vcgt` is type 1, 3 channels, 256 entries × 2 bytes = 1536 bytes; matches the `.ramp` bytes. IPS tables differ per channel (e.g. 32437 / 33261 / 31803); WOLED tables are identical (32956 each) because of fallback.
- LittleCMS builds an sRGB → profile transform and maps black/gray/white sanely.
- 1D `.cube` has `LUT_1D_SIZE 4096`, 4096 rows, endpoints 0 and 1, values in [0, 1], monotone. The stacking warning is in the header.
- Simulated additivity: IPS `a = [1.0003, 0.9994, 0.9995]`, dev 0.06 % → pass; WOLED `a ≈ [1.0702, 1.0693, 1.0693]`, dev 7.02 % → fail.

These results verify file structure and gate behaviour on simulated data, not live hardware accuracy.

### 4.3 Real-device evidence (30 Dec 2026, recorded in audit §6)

Setup: Google Pixel 7a (Android 17 / SDK 37, build `CP4A.261205.008.B2`, camera 0, FULL, RAW 10-bit RGGB, 4624 × 3472, ISO 45, AWB off) in front of the built-in ASUS VivoBook Pro 16X OLED panel `ATNA60YV02-0` (3840 × 2400 physical, SDR, 60 Hz, Windows 225 % scaling), Windows 11 build 28000, shipped Electron + UI path, 10 patches × 2 passes = 20 readings, saved `vincent.colour/1` report.

Anchor: `ASUS_VivoBook_Pro_16X_OLED_N7600PC_ATNA60YV02_0_19-09-2022.icm`; factory primaries R (0.6799, 0.3182), G (0.2313, 0.7277), B (0.1363, 0.0473), white (0.3127, 0.3291), factory lumi 351.32 cd/m². Windows ramp read-back showed identity at measurement time.

| Quantity | Estimate (camera + 2022 factory profile) |
|---|---|
| White point | xy (0.3121, 0.3270), CCT 6553 K, Δu′v′ vs D65 0.0012 |
| White vs anchor | chroma ΔE₀₀ 1.35; repeat ΔE₀₀ 0.21 |
| White luminance | 342.6 cd/m² (factory lumi × measured relative Y) |
| Primaries R / G / B | (0.6599, 0.3252) / (0.2373, 0.7125) / (0.1449, 0.0631) |
| Primary chroma ΔE₀₀ vs anchor | 5.84 / 0.83 / 4.97 |
| Gamut coverage | sRGB 99.7 %, DCI-P3 94.3 %, Rec.2020 73.2 % |
| Held-out checks (6) | median chroma ΔE₀₀ 2.28, worst 3.85; repeat median 0.02 |
| Matrix condition (pivot ratio) | 1.70 → trusted |
| Factory-matrix cross-check | disagrees: unanchored white (0.351, 0.400), xy distance 0.080; not used |

A separate WinForms patch-window probe gave white (0.3119, 0.3272), CCT 6565 K, repeat ΔE₀₀ 0.13, coverage sRGB 99.8 % / DCI-P3 95.5 % / Rec.2020 74.2 %, held-out chroma ΔE₀₀ 1.22–2.22. The differences between patch-window implementations, placement and ambient conditions are within the reported uncertainty.

**Level C real-panel evidence:** on the same OLED panel the full-drive additivity error from stored 30 Dec readings was 6.9 / 8.4 / 3.5 % (fixed-exposure probe 6.7–8.3 %). The 2 % gate therefore fails on this panel and per-channel curves correctly fall back to the gray curve. A 10 % centre white window still showed 3.5–6.8 % error, and camera exposure linearity was within ±0.5 % over 12.5–25 ms, so the gap is spectral/system behaviour rather than an exposure bug. This is recorded as evidence the gate works, not as a defect to bypass.

**Important boundary of this evidence:** the real-device session predates the security/UI changes made in this pass (the measurement core was not changed in this pass). It has not been repeated on the rebuilt APK or the packaged portable exe, and there is no second phone, second panel or reference instrument.

---

## 5. Uncertainty and limitations

1. **No reference instrument.** Nothing here is traceable to a colorimeter or spectroradiometer. Level B is anchored to a factory ICC profile dated 19 September 2022. OLED ageing, panel-to-panel variation, picture mode, auto-brightness and drift cannot be separated from camera error.
2. **Camera spectral response.** Phone camera channels are not CIE colour-matching functions; saturated primaries suffer metamerism/lens-shading/off-axis error. Held-out checks quantify self-consistency against the anchor model, not absolute truth.
3. **Ambient light and placement.** Reflections add to every reading. Live onboarding gives placement guidance, but there is no live ambient/tilt/linearity measurement — those checks are simulator-only.
4. **White only at the ends.** Level C checks drift only between first and last white; mid-session drift is not interpolated.
5. **OLED additivity.** On the reference panel full-drive white is 3.5–8.4 % below the sum of full primaries in camera rates. The gate disables per-channel curves; gray tone correction remains luminance-only.
6. **Equivalent assumptions.** Level C ICC primaries/white are sRGB/D65 assumptions. Level B gamut coverage depends on the anchor's primaries, and on nominal EDID values if no ICC is found.
7. **Open-loop profile application.** The app cannot measure what the display actually does after an ICC/ramp is loaded, after sign-in/sleep/mode changes, or under HDR/ACM. Stacking `.cube` on `vcgt` double-corrects.
8. **No HDR/ACM handling.** HDR targets are refused; SDR measurement can be wrong if Windows HDR or Auto Color Management is active on the display, and the app does not detect those states.
9. **Single-device evidence.** One phone, one panel, one Windows PC. Extrapolation to other hardware is unverified.
10. **Source of truth for claims.** Reports and UI labels must keep Level C = diagnostic and Level B = estimate. Any stronger wording would be a defect.

---

## 6. What would be needed for stronger claims

| Goal | Required work | Current status |
|---|---|---|
| Absolute colour accuracy (ΔE, white point, gamut) | Reference colorimeter/spectroradiometer measurements of the same display; calibrate/trace the camera or replace it; uncertainty budget; repeatability study across devices/panels | **Blocked** (no reference instrument) |
| Multi-device compatibility | Repeat Level B and Level C on multiple RAW-capable phones and multiple panels (OLED/LCD, laptop/external, sRGB/P3) | **Not verified** |
| Closed-loop calibration quality | Post-install verification pass with the phone and/or reference; refinement pass; A/B comparison under controlled conditions | Not implemented |
| Live capture quality gates | Live ambient, flicker/refresh-quantised exposure, linearity sweep, tilt/placement check on phone | Not implemented (simulator only) |
| HDR calibration | HDR signal path, OS HDR/ACM detection, HDR-capable capture/analysis, HDR targets | Not implemented; refused live |

Until the first row is available, Vincent Display must continue to describe Level C as a diagnostic and Level B as a camera + factory-profile estimate.
