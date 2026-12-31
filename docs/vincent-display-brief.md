# Vincent Display 1.0.0 — Software Brief, Limitations, and Open Problems

**Author of the software:** Benyamin Khodabandeh (`benkhodabandeh`)
**Brief written:** 30 December 2026
**Audience:** an expert reviewer (human or AI) asked to propose
solutions, tricks, workarounds, and smart ideas for the open problems below.

> **Historical background (added 30 December 2026, later pass).** This brief is
> a snapshot from earlier in the day and is kept for history. Some statements
> are superseded: the live Level C pattern is now 40 patches (15 gray + 24
> channel + 1 drift white), the live build's **Level B** is a camera +
> factory-ICC/EDID colour **estimate** (not the spectrally modelled Level B
> described below), the release build is non-debuggable, signing credentials are
> no longer in source, and artifacts were rebuilt. For current status, evidence
> and limits see [`production-readiness-report.md`](production-readiness-report.md)
> and [`measurement-validation.md`](measurement-validation.md).

**How to use this document.**
Sections 1–6 describe what the software is, how it works, and the exact maths
it uses today. Section 7 describes the reference hardware and what has been
observed on it. Section 8 lists every known limitation. Section 9 is the part
to work on: each area states the current state, the weak points, and the
concrete questions where new ideas are wanted. Section 10 states the rules a
proposed solution must keep. Section 11 is a quick reference of constants and
files.

The guiding rule of the whole product: **a report must never claim more than
the measurement can support.** Any idea that adds a claim must also add a way
to prove or falsify that claim.

---

## 1. Purpose

Vincent Display turns an Android phone into a meter for a computer display.
The PC shows known colour patches on the display. The phone photographs each
patch with its RAW camera and returns only camera signal. The PC does all the
colour maths, checks the data, writes a report, and can export a calibration
profile for Windows.

The product has two parts:

1. **Vincent Display for Windows** — an Electron desktop app. It connects to
   the phone over USB, shows the patches full screen on the chosen display,
   runs the session, computes the diagnostic, stores reports, and exports
   profiles.
2. **Vincent Capture for Android** — a phone app. It opens the back camera in
   RAW mode with fully locked manual settings, measures the patch in the
   centre of the image, and answers commands from the PC over a local TCP
   link tunnelled through `adb`.

The current build works at **Level C (unanchored diagnostic)**. It measures
the grey tone curve of the display relative to the display's own white, and
the tone curves of the red, green and blue channels from their own ramps. It
does not measure absolute colour. The reason and the consequences are in
Section 5 and Section 8.

---

## 2. Repository map

| Path | What it is |
|---|---|
| `electron/main.cjs` | Electron main process: window, displays, link to phone, patch window, Windows colour helper IPC. |
| `electron/preload.cjs` | Safe bridge between the renderer and main. |
| `electron/color-profile.ps1` | PowerShell helper that installs and activates an ICC profile through Windows `mscms.dll`. |
| `src/core/color.ts` | CIE colour science: xy/XYZ, RGB→XYZ matrices, sRGB, BT.1886, PQ, HLG, Lab, Luv, Bradford, CIEDE2000, ICtCp, ΔE ITP, gamut coverage. |
| `src/core/math.ts` | Small matrix/vector helpers. |
| `src/core/targets.ts` | Target definitions (7 SDR + 2 HDR), patch sets (grey, ramps, primaries, verify). |
| `src/core/lut.ts` | 3D LUT build/sample, `.cube` writer, axis-reversal counter. |
| `src/core/live.ts` | **The live Level C session**: patch pattern, exposure loop, gates, diagnostic computation, report proof. |
| `src/core/profile.ts` | **The Level C profile builder**: curve inversion, ICC v2.1 writer, `vcgt`, `.cube`, preview tables, ramp file. |
| `src/core/session.ts` | Session types, Level A/B/C flow (A and B are simulator-era paths and are not in the live build). |
| `src/core/simulator.ts`, `src/core/capture.ts` | Virtual display, virtual phone, simulated RAW camera, six simulated preflight checks. Used by tests and the simulated demo UI, not by live sessions. |
| `src/App.tsx`, `src/ui/*` | Desktop UI: Overview, Calibrate, Displays, Reports, Settings, Profile panel, charts, placement guide. |
| `src/patch/main.ts` | Full-screen colour-only patch window. |
| `src/mobile/*` | WebView UI inside the Android app (Meter, Checks, Device). |
| `android/app/src/main/java/com/benkhodabandeh/vincent/` | Kotlin native layer: camera, frame statistics, link server, JS bridge, log. |
| `android/app/src/test/.../FrameStatsTest.kt` | JVM unit tests for the frame statistics (12 tests). |
| `docs/reference-material-reference.md`, `docs/reference-material-android.md`, `docs/reference-material.md` | Notes from decompiling the reference-material DisplayCalibration 2.6 + reference app apps; includes what Vincent adopted from it. |
| `(removed)/reference-material/` | reference reference-material sources kept for reference. |
| `release/` | Build outputs: `Vincent-Display-1.0.0-portable.exe`, `Vincent-Display-Android-1.0.0.apk`. |

Stack: Electron ^37, React ^19, Vite ^6, TypeScript; Kotlin on Android;
`adb forward` for transport. Android app: `minSdk 29`, `compileSdk/targetSdk 35`,
`versionName 1.0.0`, `versionCode 2`, bridge version `1.0.0`.

Build and check commands:

```
npm run build     # tsc --noEmit && vite build
npm test          # vitest: 131 tests in 5 files (capture, color, live, profile, session)
npm run desktop:dev
npm run dist:win  # portable exe
cd android && gradle testDebugUnitTest assembleRelease   # 12 FrameStats tests
```

---

## 3. System architecture and data flow

```
+--------------------------- Windows PC ----------------------------+
|  Electron main (main.cjs)                                         |
|   - display list (physical pixels), patch window (full screen)    |
|   - TCP client to 127.0.0.1:8787  <-- adb forward --> phone       |
|   - IPC to renderer; PowerShell colour helper                     |
|                                                                   |
|  Renderer (React, src/core)                                       |
|   - live.ts: 36-patch pattern, exposure loop, honesty gates       |
|   - diagnostic maths, report, localStorage (max 15 reports)       |
|   - profile.ts: ICC v2.1 + vcgt + .cube; ProfilePanel export      |
+-------------------------------------------------------------------+
          |  newline-delimited JSON over USB (adb forward)          |
          v                                                         |
+------------------------ Android phone ----------------------------+
|  LinkServer (127.0.0.1:8787 on the phone)                         |
|  VincentBridge (JS bridge for the WebView UI and the link)        |
|  CaptureEngine (Camera2: RAW_SENSOR + MANUAL_SENSOR)              |
|   - buildRequest: all processing locked/off                       |
|   - read-back check of exposure, ISO, AE mode per frame           |
|   - FrameStats: centre circle, Bayer-aware statistics             |
|   - FrameSeries: multi-frame mean, noise, standard error          |
|  WebView UI: Meter / Checks / Device; 640 px JPEG preview         |
+-------------------------------------------------------------------+
```

Per-patch flow in a live session:

1. PC shows one patch (full-screen window on the display under test).
2. PC waits a fixed settle time (320 ms).
3. PC sends `measure {patchId, label, signal, exposureMs, frames, index, total}`.
4. Phone sets up a repeating manual RAW request, drains old frames, checks the
   capture result read-back, drops 2 settle frames, analyses the requested
   number of frames (8 in a live session), and sends `reading`.
5. PC checks the patch ID, decides whether the reading is clipped or dark,
   changes the exposure and retries up to 4 times if needed, otherwise stores
   the reading and computes the next exposure.
6. After all 36 patches, the PC runs the honesty gate, computes the
   diagnostic, and returns a `SessionResult` that includes the full proof
   (every reading, noise, drift, rejected count, duration, log lines).

---

## 4. Components in detail

### 4.1 Phone camera capture (`CaptureEngine.kt`)

- Chooses a back-facing camera whose capabilities include `RAW_SENSOR` and
  `MANUAL_SENSOR`. A physical (non-logical-multi-camera) camera is preferred so
  the RAW stream is not switched underneath.
- Opens the largest RAW size (Pixel 7a: 4624 × 3472, 10-bit, RGGB, white 1023)
  plus a small JPEG stream (1920 × 1080 from the camera) for the framing
  preview. Preview frames are scaled to 640 px wide at JPEG quality 70, at most
  one every 250 ms. The preview uses normal auto exposure and colour and is
  **never used for readings**.
- `buildRequest` creates a `TEMPLATE_MANUAL` request:
  - `CONTROL_MODE AUTO`, `AE_MODE OFF`, `AE_EXPOSURE_COMPENSATION 0`,
    `AWB_MODE OFF`, `AF_MODE OFF`, `AE_ANTIBANDING_MODE OFF`,
    `VIDEO_STABILIZATION OFF`;
  - `SENSOR_EXPOSURE_TIME = exposureNs`, `SENSOR_SENSITIVITY = iso`,
    `SENSOR_FRAME_DURATION = max(exposureNs + 2 ms, 33.333 ms)`;
  - focus at the closest distance (capped at 4.0 dioptres), OIS off,
    `NOISE_REDUCTION OFF`, `EDGE OFF`, `HOT_PIXEL OFF`, `BLACK_LEVEL_LOCK true`;
  - optional keys from the reference-material capture request, each in try/catch so a
    camera that rejects one still measures: `CONTROL_POST_RAW_SENSITIVITY_BOOST = 100`,
    `COLOR_CORRECTION_ABERRATION_MODE OFF`, `CONTROL_AWB_LOCK true`, and a
    linear `TONEMAP_CURVE [0,0,1,1]` when the camera reports curve points and
    the `CONTRAST_CURVE` mode.
  - ISO defaults to the lowest sensitivity the camera reports (Pixel 7a: 45),
    unless a caller passes one. Exposure is clamped to the device range.
- **Read-back enforcement.** For each frame the phone reads
  `SENSOR_EXPOSURE_TIME`, `SENSOR_SENSITIVITY` and `CONTROL_AE_MODE` from the
  capture result. A mismatch fails the reading with `READBACK_MISMATCH` and
  names the field. Tolerances: exposure `max(1 ms, 5 %)`, ISO `±max(1, 5 %)`,
  AE mode must be `OFF`. Up to 12 late results from the previous request are
  tolerated (`MAX_STALE_RESULTS`) before failing. After the first matching
  result, `SETTLE_FRAMES = 2` further frames are dropped before RAW frames
  are averaged.
- **Frame analysis (`FrameStats.analyse`).** Pure Kotlin, no Android types:
  - Reads only a **circle at the frame centre**. `windowFraction` is the
    circle diameter as a fraction of the short side; default and live value
    `0.15` (radius `0.075 × short side`), which is the reference-material value
    (radius `0.15 × min(w/2, h/2)`).
  - Uses only whole 2 × 2 Bayer quads whose four pixels are all inside the
    circle. At window 0.15 on a 4624 × 3472 frame the circle holds about
    53 000 quads (area πr² / 4).
  - Black level comes from `SENSOR_DYNAMIC_BLACK_LEVEL` (rounded) or
    `SENSOR_BLACK_LEVEL_PATTERN`, in Bayer order (0,0),(1,0),(0,1),(1,1).
    White level is `SENSOR_DYNAMIC_WHITE_LEVEL` if present, else
    `SENSOR_INFO_WHITE_LEVEL`.
  - Each Bayer position is averaged separately with a trimmed mean (2 % from
    each end, 0 in very small frames). Each mean is normalised:
    `(mean − black[pos]) / (white − black[pos])`; negative noise stays
    negative (no clip to zero).
  - The four positions are mapped to R, G1, G2, B with the sensor CFA order
    (RGGB, GRBG, GBRG, BGGR); G is the mean of G1 and G2.
  - Clipped pixels are counted at or above the white level; `whiteClipPct` is
    the clipped share of sampled pixels. A clip share above 0.05 % sets the
    `clipped` flag.
  - A frame buffer reuse pattern keeps memory stable.
- **Frame series (`FrameSeries`).** Frame means are combined per channel with
  a trimmed mean (drops one value from each end when n ≥ 6).
  - `stdErrorPct = se / max(mean, 0.002) × 100` where `se = sigma / sqrt(n)`.
  - `noisePct = max sigma × 100` (frame-to-frame sigma as percent of full
    scale).
  - Flags: `near-floor` if any channel mean < 0.005; `clipped` if the worst
    frame clip share > 0.05 %; `noisy` if `stdErrorPct > 1.0`.
  - Sensor temperature is not exposed by Camera2: `temperatureC = −1`.
- **Link server.** Listens on `127.0.0.1:8787` only. Accepts one PC client at
  a time. On connect it sends `hello` at once.
- **Phone log.** Every step is written to
  `/sdcard/Android/data/com.benkhodabandeh.vincent/files/logs/vincent.log`.

### 4.2 USB link protocol

Newline-delimited JSON. The PC runs `adb forward tcp:8787 tcp:8787`, then
connects to its own `127.0.0.1:8787`. The phone's LinkServer receives the
connection through adb.

| Direction | Message | Fields |
|---|---|---|
| Phone → PC (at connect) | `hello` | `type`, `ok`, `device`, `sdk`, `bridgeVersion`, `capabilities{phoneName, manufacturer, model, osBuild, sdk, cameraList, cameraId, rawSupported, manualSensor, hardwareLevel, rawBitDepth, cfa, rawSizes, whiteLevel, isoRange, exposureRangeMs, lens, ois, flashPresent, activeArray}` |
| PC → phone | `measure` | `type`, `patchId`, `label`, `signal:[r,g,b]`, `exposureMs`, `frames`, `index`, `total` |
| PC → phone | `end` | `type` |
| Phone → PC | `reading` | `type`, `patchId`, `frames`, `exposureMs`, `mean:[R,G,B]`, `stdErrorPct`, `noisePct`, `whiteClipPct`, `flags[]`, `temperatureC` |
| Phone → PC | `error` | `type`, `patchId`, `code`, `message`; codes include `NOT_OPEN`, `PERMISSION`, `NO_RAW_CAMERA`, `NO_RAW_SIZE`, `REQUEST_FAILED`, `READBACK_MISMATCH`, `RAW_FORMAT`, `RAW_BUFFER`, `FRAME_FAILED`, `TIMEOUT`, `DISCONNECTED` |
| Phone → PC | `end` | `type`, `ok`, `readings` |

PC side: one pending request per patch ID (duplicate → `BUSY`), 25 s timeout
per patch (`TIMEOUT`), disconnect fails pending requests, log lines are
written to the PC log. The PC session discards any reading whose `patchId`
differs from the active patch, and counts it in `rejected`.

### 4.3 PC live session (`src/core/live.ts`)

**Pattern:** 36 patches, fixed order, deterministic IDs 0…35:

- 11 greys: 100 %, 90 %, 75 %, 60 %, 50 %, 40 %, 30 %, 20 %, 10 %, 5 %, 0 %
  (IDs 0…10; ID 0 is white, ID 10 is black).
- 8 drive levels for red, then green, then blue: 15 %, 30 %, 45 %, 50 %,
  60 %, 75 %, 90 %, 100 %. Each patch has only that display channel on
  (IDs 11…18 red, 19…26 green, 27…34 blue).
- Final white at 100 % (ID 35) for the drift check.

**Targets:** 7 SDR targets are offered: sRGB (piecewise), Rec.709 video
(BT.1886 γ 2.4), Display P3 (piecewise), P3-D65 video (γ 2.4), DCI-P3
theatrical (DCI white, γ 2.6), Adobe RGB (γ 2.19921875), Rec.2020 SDR
(BT.1886 γ 2.4). HDR10 and HLG are defined in `targets.ts` and the maths for
PQ/HLG exists in `color.ts`, but a live session refuses HDR targets: "needs
the HDR path, which is not part of this build".

**Live limits and exposure control (this is the "AE" topic):**

- Auto exposure on the phone is **always off** during a measurement
  (`AE_MODE_OFF`, verified by read-back). The PC chooses the exposure for each
  patch and sends it in the `measure` command. ISO is fixed at the device
  minimum.
- `LIVE_LIMITS`: `targetPeak 0.45` (brightest channel should land near 45 % of
  RAW full scale), `minExposureMs 4`, `maxExposureMs 100`, `startExposureMs 40`,
  `framesPerPatch 8`, `settleMs 320`, `maxRetries 4`, `maxNoisePct 2.0`,
  `maxDriftPct 3.0`.
- Reading classification on the PC: `peak = max(mean R,G,B)`;
  **clipped** if flag `clipped` or `whiteClipPct > 0.05` or `peak > 0.9`;
  **dark** if flag `near-floor` or `peak < 0.012`.
- Retry logic (only if attempts remain):
  - clipped: `next = clamp(min(exp × 0.6, exp × 0.45 × 0.8 / max(peak, 0.5)), 4, 100)`
    — treated as a bad result, measurement repeats with the lower exposure.
  - dark: `next = min(100, exp × (0.45 × 0.7) / max(peak, 0.02))` — retry
    higher.
  - an accepted reading with `peak > 0.05` sets the next patch's starting
    exposure to `clamp(exp × 0.45 / peak, 4, 100)`.
  - retryable link errors (`TIMEOUT`, `DISCONNECTED`, `NOT_OPEN`,
    `FRAME_FAILED`, `REQUEST_FAILED`) also consume an attempt.
- Every patch therefore usually gets its own exposure time (for example,
  the last patch of the 30 Dec session used 11.8 ms). All ratios rely on the camera
  response being linear in exposure × time, normalised as `mean / exposureMs`.
- **Honesty gate before any maths:** if the first white patch has `near-floor`
  or `max(mean) < 0.004`, the session throws: "The phone camera saw almost no
  light on the white patch… No report was saved."
- **Warnings:** a channel whose full-drive patch was not strong/unclipped
  (mean in 0.01…0.9) or that had too few points; white drift > 3 %; noise
  > 2 %; rejected responses > 0.

### 4.4 Diagnostic maths at Level C (`live.ts`)

All signal values are normalised camera readings after black-level
subtraction and white-level normalisation (0…1 of full scale).

- **Camera luminance proxy:** `camLum = 0.25·R + 0.6·G + 0.15·B`.
  **Rate:** `rate(r, ch) = mean[ch] / max(exposureMs, 0.01)`.
  `lumRate(r) = camLum(mean) / max(exposureMs, 0.01)`.
- **Grey tone curve:** for each grey patch except the final drift white,
  `rel = lumRate(reading) / lumRate(white)` (white = patch 0).
  `targetRel = 1` for sRGB piecewise, `v^gamma` for pure gamma, or BT.1886
  with `Lw = 1, Lb = 0, γ = 2.4` (i.e. `v^2.4`). `devPct = (rel − targetRel) × 100`.
  `maxDevPct` uses patches with signal ≥ 0.05.
- **Measured gamma:** least-squares slope of `ln(rel)` against `ln(v)` on
  grey patches with `0.1 ≤ v < 1` (white and dark excluded, no intercept):
  `gamma = Σ ln(v)·ln(rel) / Σ ln(v)²`.
- **Channel tone (per display channel R, G, B):** the 8 ramp patches of that
  channel plus the black patch are used. The camera channel with the
  strongest rate at full drive is chosen (`cam`). The black rate is clamped
  to at most half the full-drive rate. `rel = (rate − blackRate) / (fullRate − blackRate)`
  clamped to 0…1.25; `targetRel` as above; points are `signal = v`, `rel`,
  `targetRel`, `devPct`. Gamma is the same log-log slope on `v ∈ [0.1, 1)`.
  A channel is marked **reliable** only when: the full-drive patch is not
  `near-floor` and not `clipped`, its mean on the chosen camera channel is in
  0.01…0.9, at least 4 points exist, at least 3 points are above floor
  (`v < 1` and `rel > 0.004`), and `0.5 < gamma < 4.5`.
- **Channel balance at 50 % drive relative to each channel's own full drive:**
  for channel c (R, G, B) with camera channel k, black rate b_k clamped to at
  most half the full-drive rate:
  `ratio(c) = (rate(c 50 %, k) − b_k) / (rate(c 100 %, k) − b_k)`;
  `rg = ratio(R) / ratio(G)`, `bg = ratio(B) / ratio(G)`.
  Camera leakage of the other primaries cancels because the same camera channel
  is used at 50 % and 100 % (the old white-normalised formula was biased by
  crosstalk).
- **Drift:** `|lumRate(last white) − lumRate(first white)| / lumRate(first white) × 100`.
- **Noise:** mean and max of `stdErrorPct` over all accepted readings.
- **Verdict:** `diagnostic`; the report carries `gates` with a single
  informational row "Anchored accuracy claims — Needs Level A or B — Not
  evaluated".
- **Report proof:** `live` object keeps device, bridge version, camera ID,
  hardware level, RAW format, exposure/ISO ranges, lens, every reading
  (patch ID, label, signal, exposure, frames, mean, stdErrorPct, noisePct,
  whiteClipPct, flags), mean/max noise, drift, rejected count, duration, and
  the full timestamped log.

### 4.5 Level C profile export (`src/core/profile.ts`, `ProfilePanel.tsx`)

The profile is built from a diagnostic report (`buildLevelCProfile`):

- Needs at least 4 finite grey points and a non-HDR target.
- **Grey knots:** grey points are sorted, white normalised to 1, and the
  response is forced non-decreasing (a white point is appended if missing).
- **Grey correction curve:** 1024 entries. `curve[i] = invert(native, targetRel(i/1023))`
  where `native` is the measured grey response (piecewise linear in the
  knots). `target <= black floor` gives 0; `target >= 1` gives 1; values are
  forced monotone; endpoints are 0 and 1. This is a signal → signal curve the
  display should follow so its tone matches the target.
- **Per-channel curves:** for each display channel whose ramp was `reliable`,
  knots are `(0,0)` plus the ramp points, white-normalised the same way; a
  channel curve is built with the same inversion. A channel that is not
  reliable keeps the grey curve. `measuredChannels` lists the channels that
  got their own curve. The UI/report states when a channel fell back.
- **Gains reported:** mid-tone gain (at 50 %), min and max gain over 5–100 %
  for the grey curve and each channel curve.
- **ICC v2.1.0 profile** (`writeIccProfile`):
  - Header: 2.1.0, class `mntr`, data `RGB `, PCS `XYZ `, D50 PCS illuminant,
    creator `VDSP`.
  - Tags: `desc` (describes it as Level C tone and channel balance),
    `cprt` (limits text: grays track native white; white point and primaries
    are the target assumptions, not measured; no ΔE, gamut, cd/m²; not
    certified),     `wtpt` D50, `chad` Bradford matrix from D65 to D50,
    `rXYZ/gXYZ/bXYZ` = assumed sRGB primaries adapted to D50 (labelled
    assumption, not measured; the target's wider primaries are never written,
    because that would declare a gamut the panel may not have),
    `rTRC/gTRC/bTRC` = target tone curve (1024-entry 16-bit table;
    the display response *after* correction), `vcgt` = three 256-entry 16-bit
    tables (R, G, B) taken from the correction curves.
- **`.cube` 3D LUT:** 33³ grid built from the same three 1D channel curves
  (R output from R input only, etc.). Values clamped to 0…1.
- **Windows Color Management** (`ProfilePanel.tsx` + `electron/color-profile.ps1`):
  - Button calls `vincent:color-set`: the helper copies the `.icc` into the
    Windows colour folder, associates it with the display under test (found
    by the display's physical bounds/centre), sets it as the default profile
    for the current user (falls back to system scope, with an elevation
    path when needed), and tries `SetDeviceGammaRamp` to load the curve at
    once. The result reports `isDefault`, `rampApplied`, `rampError`, scope,
    installed path; it does not claim the ramp is active when Windows
    refused it.
  - `vincent:color-restore` puts the previous default profile back.
  - `vincent:color-status` queries current state.
- Both `.icc` and `.cube` can be downloaded to Downloads.
- Reports live in `localStorage` under `vincent.reports.v1` (newest 15 kept;
  `vincent.anchors.v1`, `vincent.prefs.v1` exist for the simulator/anchor
  data). The UI shows reports with Measured gamma / Tone deviation / White
  drift for diagnostic reports; the Level C report page has a preview, export
  panel, and manual install steps.

### 4.6 Phone-side checks (`src/mobile/LiveApp.tsx`)

The phone's Checks tab (real device) runs 4 checks plus an optional dark
measurement:

1. **Device capability** — RAW_SENSOR + MANUAL_SENSOR + camera present;
   lists model, hardware level, RAW size, bit depth, CFA, ISO range, exposure
   range, lens, OS build.
2. **PC link** — local server listening on 127.0.0.1:8787 (starts it if
   needed); reports connected vs waiting.
3. **Camera permission** — Android camera permission.
4. **Camera open and settings read-back** — opens RAW camera, measures a
   test patch at 20 ms with 2 frames at window 0.15, checks it succeeds and
   reports applied exposure, frames, signal, noise. Failure shows cause and
   next action.
5. **Dark frames** (separate button) — 24 frames at 8 ms, noise limit
   0.25 % of full scale.

The simulator UI (`src/mobile/checks.tsx` + `capture.ts`) has six richer
checks (capability, read-back, dark, flicker, linearity, placement), but they
run against the virtual camera only. Their limits are defined in
`CAPTURE_LIMITS`: flicker residual 0.5 %, linearity 0.5 %, ambient 5 lux,
centre offset 6 %, tilt 4°, coverage 70 %, noise floor 0.25 %, clip 0.05 %,
target peak 0.55, exposure 4–100 ms, 8 frames/patch, 24 dark frames, flicker
exposure 100 ms, dark drift 1 LSB.

---

## 5. Trust levels and the honesty policy

- **Level A — Reference-anchored:** camera calibrated against reference
  patches on a known display; claims absolute colour (ΔE, cd/m², white
  point, gamut). Defined in `session.ts`, not in the live build.
- **Level B — Spectrally modelled:** display model from measured primaries and
  grey ramp plus a camera model. Defined in `session.ts`, not in the live
  build.
- **Level C — Unanchored (diagnostic):** the live build. Measures grey tone
  relative to native white and per-channel tone from own ramps. No ΔE, no
  nits, no white point, no gamut, no certification. The exported profile is
  explicitly a Level C "tone and channel balance" profile: greys track the
  display native white; white point and primaries in the ICC are the target
  assumptions, not measurements.

Every report states its level. The level is never chosen by the software to
look better; A/B cannot be produced without anchor data.

---

## 6. Reference hardware and observed behaviour

- **Phone:** Google Pixel 7a (`35111JEHN11103`), Android 17 / SDK 37, build
  `CP4A.261205.008.B2`. Camera 0 (back), hardware level FULL, RAW_SENSOR
  10-bit RGGB, white level 1023, RAW sizes 4624 × 3472, 4624 × 2608,
  2312 × 1736, ISO range 45–8982, exposure range 0.06973–16000 ms, lens
  5.4 mm f/1.9, OIS present (switched off), flash present (off), logical
  camera preferred physical.
- **Display under test:** laptop built-in panel, 3840 × 2400 physical
  (Windows scale 225 %, 60 Hz, 24-bit, SDR). The PC app reports the physical
  size as 3841 × 2401 px because Electron converts DIP bounds to screen
  pixels and rounds (known 1-px rounding artefact).
- **Observed live sessions:**
  - 29 Dec 2026, 11:40 — earlier build, sRGB target: gamma 2.04, tone
    deviation 1.3 %, white drift 0.14 %; channel ratios at 50 % drive R/G
    107.6 %, B/G 95.2 %.
  - 30 Dec 2026, 12:09 — Rec.709 video target, current 36-patch PC pattern
    with the 50 % square window (before the circle change): 36 patches,
    40 responses (retries included), gamma 2.04, tone deviation 3.9 %,
    white drift 0.08 %. Earlier successful runs had a strong white signal
    (for example 0.57 / 0.99 / 0.82 normalised on the 29 Dec run).
- **After the latest rebuild (30 Dec 12:22):** the release APK was installed
  on the Pixel 7a. A read-back check at 20 ms, 2 frames, window 0.15 passed:
  read-back ok, noise 0.001 %, signal 0.0014/0.0031/0.0029 (camera in
  darkness, so `near-floor` flag). The phone log shows `window=0.15`. The new
  centre-circle statistics and the extra request locks have **not yet** been
  validated in a full session against a lit display.
- **Release state:** `release/Vincent-Display-Android-1.0.0.apk` matches the
  current source (30 Dec). `release/Vincent-Display-1.0.0-portable.exe` is
  from 29 Dec and does not contain the 30 Dec PC fixes (needs
  `npm run dist:win`). The Android release build currently has
  `isDebuggable = true` and minify off (internal use).

---

## 7. What the reference-material reference contributes

`docs/reference-material-reference.md`, `docs/reference-material-android.md` and
`docs/reference-material.md` describe reference-material DisplayCalibration 2.6
(PC, .NET) and reference app (Android). Key ideas that are better than
Vincent's earlier approach and were adopted:

- centre circle reading area (radius `0.15 × min(w/2, h/2)`);
- hardened RAW request: post-RAW boost 100, aberration off, AWB lock, linear
  tonemap;
- separate per-channel tone curves, three `vcgt` tables, `.cube` from those
  curves, one-press Windows Color Management install.

Ideas from reference-material **not** yet adopted (candidates for the reviewer to
consider, with caveats):

- **camera → XYZ calibration** from 4 references (white + R/G/B on a known
  sRGB display), white weighted ×10 in the 4 × 3 pseudo-inverse; fallback
  fixed matrix `C1` and an AMOLED variant. reference-material validates references
  with a very loose CIEDE2000 > 200 warning.
- **display model**: grey levels with 7 drive patterns
  `(t,t,t) (t,0,0) (0,t,0) (0,0,t) (t,t,0) (0,t,t) (t,0,t)` plus colour grid
  samples, fitted per channel X/Y/Z with a constrained quadratic program,
  resampled to 32³ and tri-cubic fitted for a smooth invertible model.
- **colour balance servo** (mode 2): bracket the display R/G/B drive bytes and
  find ratio = 1 with cubic spline interpolation.
- golden-ratio manual exposure search (reference-material: between bounds, max 25
  rounds, 90 s timeout), ISO 100, lens-shading map division in software,
  8-frame average.
- ICC v4.2.0 with 8-bit 256-entry `vcgt` (Vincent uses ICC v2.1 with 16-bit
  `vcgt`).

---

## 8. Limitations of the current build

### 8.1 Measurement and claims
- **No absolute colour.** No camera colour calibration exists. Camera R/G/B
  response has unknown spectral sensitivity and strong channel crosstalk. So
  no ΔE, no cd/m², no white-point correction, no gamut measurement.
- **Grey tone is relative to the display's own white.** The native white point
  and colour temperature are never corrected. Greys track the native white.
- **Per-channel curves are shape-only.** They normalise each channel to its
  own full drive and subtract black from the camera's chosen channel. Linear
  camera crosstalk cancels from those ratios under the linearity assumption,
  but the camera's spectral response is still unknown and unvalidated. A
  display-primary decomposition test on the stored 30 Dec report failed its
  additivity check (see addendum), so the assumption is not proven on this
  hardware.
- **No verification pass.** Nothing measures the display again after the
  profile is installed. The exported curves are open-loop corrections from one
  measurement.
- **Black is not modelled.** The black patch is used only for the channel
  ramps (and clamped); the grey curve starts at the measured black relative
  value but there is no absolute black level, contrast ratio, or ambient
  black reflection measurement. Readings near the camera noise floor are
  unreliable.
- **Display type unknown.** No AMOLED/LCD/RGBW distinction, no EDID read
  (`edid: "—"`); no per-display profile across machines.
- **Warm-up and drift** are only observed through one first-vs-last white
  comparison (warning at > 3 %). There is no enforced warm-up period, no
  automatic re-run, and no temperature data (Camera2 does not expose sensor
  temperature; `temperatureC = -1`).
- **PWM / backlight flicker** is not measured on the real phone (only in the
  simulator). The 8-frame average and the locked exposure may or may not
  average it out; the frame rate floor is 30 fps (`SENSOR_FRAME_DURATION`
  ≥ 33.3 ms) and frame arrival is not phase-locked to the display refresh.
- **Ambient light and glare** are not detected. Room light reflecting off the
  screen or phone case can add signal; the only guard is the near-dark gate
  on the white patch. The user instructions say to darken the room and
  shield the gap, but nothing measures it.
- **Placement/tilt/coverage** are guided only by an illustration and the
  phone preview; there is no real automated framing, tilt, distance or
  ambient-light check on the device (the simulator has simulated versions).
- **Lens shading is not corrected.** A small centre circle limits the
  gradient; there is no per-pixel flat-field division.
- **Screen structure effects** (subpixel layout, moiré with the camera pixel
  grid, local dirt/reflections inside the 15 % circle, screen pixel
  response at low levels) are not handled.
- **A single display is measured at a time.** A session runs on one display
  with a full-screen patch window; the control UI must live on another
  display (or be covered). HDR displays are not supported (SDR targets only,
  8-bit patch window, no HDR mode switch).

### 8.2 Exposure, timing, and capture
- **AE is always off; ISO is fixed at the lowest value.** The PC chooses one
  exposure per patch. There is no multi-exposure bracketing, no ISO change,
  no HDR merge. Dark patches rely on a low exposure or risk `near-floor`;
  bright patches risk clipping and are retried.
- **Exposure search is a simple proportional step** with hard bounds
  (4–100 ms in a session, device range 0.07–16000 ms unused outside that
  window). It usually converges in 1–2 retries, but it is not optimal: it
  starts at the previous exposure, retries consume time and can exhaust the
  4 retries on sudden changes (e.g. a very dark patch right after a bright
  one, or flicker). reference-material's golden-ratio search is an alternative not
  adopted. Device exposure quantisation and per-patch exposure differences
  add noise if the sensor is not perfectly linear.
- **Sensor linearity across exposure is assumed, not checked on the real
  device** (the simulator has a linearity check). The whole rate
  normalisation (`mean / exposureMs`) depends on it.
- **Read-back drops two settle frames and tolerates 12 stale results**; a
  camera that never reports the requested exposure fails after that. On a
  slow camera or under load this could fail.
- **Per-patch timeout is 25 s** at the PC and the link accepts one client at
  a time; there is no reconnect/resume in the middle of a session; the phone
  must keep the app in the foreground.
- **Fixed 320 ms settle** after a patch appears; no display-response or
  overdrive settling measurement.
- **Preview uses auto exposure and auto white balance**; it is clearly
  labelled as a framing aid, but it is a different camera pipeline from the
  RAW readings.
- **Frames are averaged after 8 individual RAW analyses**, each using the
  centre circle and 2 % trim; hot pixels are off and trimming helps, but
  fixed-pattern noise / dark-current drift between frames is not modelled.
- **Temperature compensation is absent** (`temperatureC` is always −1).

### 8.3 Software, platform, and workflow
- **Reports live in browser `localStorage`** (`vincent.reports.v1`, max 15).
  There is no report export/import or project file; clearing app data loses
  them. Anchors store (`vincent.anchors.v1`) exists but no real anchor flow.
- **Levels A/B and the simulated phone engine exist in code but not in the
  live product.** `src/core/session.ts` still carries the simulator-era
  A/B flow; `capture.ts`/`simulator.ts` power the simulated demo and tests.
  HDR maths exists in `color.ts` but no HDR path is wired.
- **Windows-only install path.** Profile activation relies on PowerShell,
  `mscms.dll`, WCS and `SetDeviceGammaRamp`. It may fail (non-elevated,
  per-user list disabled, Windows colour management off) and reports that
  honestly. Many colour-managed apps and the Windows desktop compositor may
  ignore `vcgt`; the `.cube` needs LUT-aware apps. There is no verification
  that the curve is active or that the screen visibly changed.
- **Physical display size is rounded** by Electron (3841 × 2401 reported for
  a 3840 × 2400 panel).
- **Release artefacts:** Android release build is `isDebuggable = true`,
  minify off, signed with a repo keystore; the portable Windows exe predates
  the latest PC fixes.
- **Protocol versioning:** `bridgeVersion` is sent in `hello` but the PC does
  not enforce a compatibility check; there is no capability negotiation for
  new commands.
- **Tests:** 131 JS tests and 12 Kotlin frame-stat tests. Tests run against
  pure functions and the simulator; they do not cover real camera behaviour
  or Windows profile activation end-to-end.
- **Single platform focus:** Android phone + Windows PC only. No macOS/Linux
  install path, no iOS app.

---

## 9. Work areas and questions for the reviewer

Each area below states the current state and the questions where new ideas,
tricks, or workarounds are wanted. The reviewer is free to propose anything
that fits Section 10: algorithms, formulas, calibration procedures, signal
processing, statistics, measurement protocols, UX checks, or experiments to
test an idea.

### Area 1 — Mapping the camera: camera → XYZ and camera colour calibration
**Current state:** camera output is treated as raw normalised R/G/B signal.
Only relative ratios are used (tone shapes, channel balance). There is no
conversion to XYZ, no camera calibration, no reference capture, no
validation of camera response. reference-material's 4-reference method (white + R/G/B
patches on a known sRGB display, weighted 4 × 3 pseudo-inverse) is documented
but not implemented.

**Questions:**
1. What is the cheapest, honest way for a user to calibrate the camera colour
   using only a display and the phone? Can the target display itself serve as
   the reference (self-referential risk: it is uncalibrated), or must the
   reference be a known display, a printed chart, or a light source? What
   happens to the claim if the reference is assumed sRGB?
2. How should references be captured: which patches (white + primaries, or
   more: secondaries, grey ramp, skin tones), how many frames, which
   exposures, how to reject bad captures? How should white weighting work,
   and how should conditioning/uncertainty of the 4 × 3 fit be checked?
3. Can the phone's reported camera colour data (the capture result's colour
   correction gains/matrix, AWB state, sensor colour filter data) and the
   lens-shading map be used to improve or verify a calibration without a
   reference object? Can lens shading be corrected in software cheaply
   (e.g. using the phone's own shading map, or relative flat-field from a
   uniform white patch)?
4. What reference validation is meaningful (reference-material accepts ΔE up to 200
   — clearly too loose)? What cross-checks (independent patches, second
   display, repeat captures at different exposures) are needed before
   claiming "Level A/B"?
5. What is the minimum viable Level A/B ladder: camera→XYZ only (colour
   ratio/white point), then display model (primaries from measurements),
   then absolute luminance? Which claims become justified at each step, and
   which stay assumptions?
6. How should per-phone calibration be stored and identified so a
   recalibration is traceable (phone model, serial, OS build, camera ID,
   lens, reference data, date), and how should it expire or invalidate after
   OS updates?

### Area 2 — Exposure and capture control (the "AE" topic)
**Current state:** Phone AE is forced OFF and read back. The PC picks one
manual exposure per patch using a proportional step with target peak 0.45 of
full scale, bounds 4–100 ms, 8 frames per patch, 4 retries, fixed lowest ISO,
and fixed 320 ms settle. Dark patches may be near the sensor floor; clipped
patches are retried lower. Everything assumes sensor linearity in exposure.

**Questions:**
1. What is the best exposure policy under the constraints (AE off, ISO fixed
   minimum, 10-bit RAW, 33.3 ms minimum frame duration)? Options to compare:
   golden-ratio/bisection search, direct prediction from the known patch
   signal and display gamma, a proportional controller with damping,
   per-patch bracketing (e.g. two exposures and merge), starting each patch
   from a global exposure found on white, per-channel exposure instead of
   luminance peak.
2. Is multi-exposure HDR merging (e.g. short + long exposure for dark
   patches) worth it for tone accuracy and noise, or does it add linearity
   error? How to merge frames with per-frame error weighting from shot noise?
3. Is there a safe way to use the camera's own AE/preview only to *seed* the
   manual exposure (not for measurement), then lock and read back? What
   about using AE with `AE_LOCK`? Does that risk violating the read-back
   contract?
4. Should ISO be allowed to rise for very dark patches (noise vs
   quantisation trade-off), and how to decide? What is the optimal ISO for
   RAW linearity and noise on typical phone sensors?
5. How should the exposure loop handle: flicker/PWM (exposure chosen as an
   integer multiple of the backlight or refresh period?), very dark patches,
   sudden brightness changes between neighbouring patches, device exposure
   quantisation, and retry budget? Can exposure be scheduled from the
   pattern (known order) or adapt within a single patch sequence?
6. Timing: how long should the settle be after a full-screen patch changes
   (LCD overdrive, OLED response, window compositing)? Can the PC detect
   when the patch is actually on screen instead of a fixed 320 ms?
7. Frame selection: 8 frames is a fixed count. What is the optimal number of
   frames, weighted averaging, sigma-clipped mean, or sequential stopping
   based on measured noise? How to handle dropped frames, stale results,
   and frame-to-frame drift within a patch?
8. Can a linearity check (signal vs exposure sweep on a lit patch) be run on
   the real phone cheaply and used to correct or flag non-linear response?
9. How to measure and correct sensor temperature effects (Camera2 exposes no
   temperature): dark-frame tracking over time, waiting times, or modelling
   fixed-pattern noise from dark frames?

### Area 3 — Signal processing and data treatment
**Current state:** per-frame trimmed mean (2 % per Bayer position) over a
centre circle of diameter 15 % of the short side; Bayer-aware black level
subtraction; G = mean(G1, G2); clip counting; multi-frame trimmed mean;
standard error and noise as percent of full scale. No flat-field, no
linearity correction, no crosstalk matrix, no per-pixel pixel-response
correction, no outlier rejection across frames beyond trimmed mean.

**Questions:**
1. Is the 2 % trim optimal? Should trimming be symmetric, use MAD or
   percentile clipping, or be adaptive to the noise level? How does trimming
   behave near clipping (asymmetric tail)?
2. Should G1 and G2 stay separate longer (e.g. for noise models or
   crosstalk), or is averaging always better?
3. How should the circle size be chosen adaptively: larger for noise in dark
   patches, smaller for uniformity in bright patches? Should the region
   avoid screen edges, bezels, and known dead zones? Could multiple circles
   detect non-uniformity (vignetting, reflections, dirt) and reject a bad
   placement?
4. How to treat saturated/clipped pixels: is `whiteClipPct > 0.05 %`
   threshold right? Should partial clipping be recovered (e.g. estimate from
   unsaturated frames at a lower exposure)? What about blacks below the black
   level / negative noise values?
5. How to detect ambient light, reflection, or an object in the circle using
   only camera data (e.g. colour of the dark patch vs expected black,
   angular uniformity, comparison with a neighbouring region, temporal
   flicker)?
6. Should there be a fixed-pattern-noise / dark-frame calibration (average
   of many dark frames) stored on the phone per exposure/ISO/temperature?
7. How should screen-pixel-grid moiré be avoided or detected (slight
   defocus? focus at closest distance? check spatial variance inside the
   circle)? Does the current "focus at closest" always land on the screen
   surface?
8. What statistical model should each reading carry (mean, standard error,
   noise, frames, flags) so the PC can weight patches properly instead of
   treating all points equally in curve fitting and inversion?
9. Can the ratio of the two greens, or the raw Bayer pattern, reveal light
   leaking around the phone or off-axis viewing angle?

### Area 4 — Display model, tone algorithm, and calibration maths
**Current state:** Level C measures grey tone (camera luminance proxy
0.25R + 0.6G + 0.15B relative to white) and per-channel ramps (strongest
camera channel, black-subtracted, normalised to full drive). Correction is
an inverse of piecewise-linear measured response against the target curve,
1024-entry per-channel 1D curves, open-loop. Grey assumption: greys track
native white; white point/primaries are target assumptions.

**Questions:**
1. What is the most defensible way to compute grey tone from an uncalibrated
   camera's R/G/B without a colour calibration? Is the fixed camera luma
   weighting (0.25/0.6/0.15) the best choice, or should the weighting be
   derived from the display's white reading, from a known target white, or
   from a camera sensitivity assumption?
2. Can a 3 × 3 crosstalk correction be estimated without a reference (e.g.
   from pure R, G and B ramps at high drive: the off-diagonal leakage gives a
   mixing matrix)? If yes, how to regularise and validate it? Would removing
   crosstalk make per-channel tone and channel balance far more accurate at
   Level C?
3. Is per-channel tone from ramps (other channels off) the best way to
   predict channel behaviour on mixed colours? How do liquid crystal/OLED
   panels behave when multiple channels are driven (power, colour crosstalk,
   temporal dithering)?
4. Should the black patch be subtracted in the grey curve and channel ramps
   differently? How should the black floor, BT.1886 effective gamma, and
   near-black roll-off be handled? Is the current treatment (clamped black
   rate in ramps; black floor returns 0 in curve inversion) causing visible
   black crush or lifted blacks?
5. Curve inversion: piecewise-linear through a few noisy knots, forced
   monotone, clamped to [0,1]. Would a smoother fit (monotone cubic/PCHIP,
   parametric EOTF fit, weighted regression, smoothing spline, polynomial
   with constraints) be better and more robust to noise? How to avoid
   over-fitting noise at low levels and avoid banding/axis reversals?
6. How should unreliable channels and noisy points be handled (confidence
   weighting, shrinking a channel curve toward the grey curve, rejecting
   points with large noise)? What is the right fallback when a channel is
   only partly reliable?
7. Should the correction be limited (gain caps, e.g. no more than X % boost
   or cut) to avoid banding, posterisation or black crush? How to report
   the cost of a correction honestly?
8. Is a closed-loop iteration feasible at Level C: apply the profile, run a
   short verification set (independent patches, e.g. the existing
   `verifyPatchSet`), and refine? How many iterations, how to avoid the
   loop diverging or chasing noise?
9. What could move Vincent beyond Level C using the reference-material-style model
   (white point from camera calibration, primaries from measured colour
   grids, 32³ tri-cubic display model, 7 drive patterns per level)? What
   is the smallest set of measurements that gives a real, defensible claim
   about white point and gamut? How to keep the claim honest if the camera
   calibration is only approximate?
10. Is there a useful way to estimate display native white (colour
    temperature) from the uncalibrated camera, possibly with a weak claim
    ("native white is warmer/cooler than D65")? What would make that claim
    valid?
11. How should HDR targets (PQ/HLG) be supported later: 10-bit patch window,
    Windows HDR mode, absolute luminance via calibration, tone mapping
    interference? Is it even feasible with this camera method?

### Area 5 — Profile formats, Windows delivery, and applied-state checks
**Current state:** ICC v2.1 with 1024-entry target TRC, D50-adapted target
primaries, Bradford `chad`, and three 256-entry 16-bit `vcgt` curves;
`.cube` 33³ of the three 1D curves. Windows helper copies to colour folder,
associates, sets default, attempts `SetDeviceGammaRamp`; restore button.
No check that the curve is actually applied to the display output, and no
verification measurement.

**Questions:**
1. Is `vcgt` with 16-bit tables the best Windows delivery path? How do
   Windows 11 WCS, per-user default profile, `SetDeviceGammaRamp`, display
   driver LUTs, and "automatically manage colour" interact? What can be
   verified programmatically (e.g. read back `GetDeviceGammaRamp`) to prove
   the ramp is active?
2. Should Vincent offer a per-profile `.cube` / ICC v4 / colour LUT for
   apps that ignore `vcgt` (games, video players, photo editors)? What is
   the best way to describe a Level C profile honestly in export formats?
3. The ICC colorants are target assumptions, not measurements. Is that the
   right structure for a calibration-only profile? Should the profile be
   built differently so colour-managed apps do not wrongly assume measured
   gamut (e.g. minimal `desc`/`cprt` warnings, or a separate "calibration
   only" workflow)?
4. The `.cube` is a 1D-per-channel LUT stored as 33³. Would a smaller/larger
   size, or a `.3dl`, or a direct LUT format be better? How to keep
   `.cube` honest and avoid banding near black?
5. How should the Windows helper verify the applied state after install and
   after sign-in/sleep/mode changes? Can it detect displays where per-user
   scope fails and choose system scope automatically without prompting
   repeatedly?
6. Multi-display and mixed-DPI setups: matching the correct display when
   the UI and patch window are on different displays, at 225 % scale, with
   rounding (3841 vs 3840). How to get exact physical geometry?
7. How to store, export, and re-import calibration sessions and profiles so
   a user can move a calibration to another PC or restore after a Windows
   update (currently localStorage only, max 15)?

### Area 6 — Checks, user workflow, and measurement integrity
**Current state:** phone Checks tab has 4 real checks plus optional dark
frames. Flicker, linearity, placement/tilt/ambient/coverage checks exist
only in the simulator. PC session has first/last white drift and noise
warnings. Placement is an illustration plus live preview. No user guidance
on phone-to-screen distance/angle beyond the guide picture.

**Questions:**
1. Which real-device checks can be implemented cheaply and should be
   mandatory before a session: flicker (multiple exposures at fixed signal
   or high frame rate over time), linearity (signal vs exposure on white),
   placement (brightness uniformity across the circle / off-centre check),
   ambient light (dark patch level with the screen black), coverage (white
   patch clipped area / edges)?
2. Can the phone's own sensors help (ambient light sensor, gyroscope/level,
   accelerometer, distance sensor) to guide placement and steady the phone
   without extra permissions or privacy issues?
3. How can the preview image be used for alignment (e.g. show the 15 %
   circle overlay, live centre marker, brightness uniformity guidance)
   without implying the preview is the meter?
4. What is a robust automatic "is the phone facing the screen?" check? How
   to detect the phone is held too far (patch does not fill the circle /
   bezel visible), too close (defocus), tilted, or sees a reflection?
5. How should a session handle user movement or auto-brightness changes on
   the display mid-session (detect with a second white patch, abort and
   restart if drift exceeds threshold)?
6. What should the verification pass (independent patches from
   `verifyPatchSet`) report at Level C: shape agreement only, or a
   provable repeatability figure? How to present "what changed" honestly
   without absolute ΔE?
7. Session duration is currently long (36 patches × ~0.3 s settle + 8
   frames + retries × 30 fps pacing ≈ several minutes). How to shorten it
   without losing accuracy: fewer frames, smarter exposure, parallel preview,
   adaptive patch set, sparse sampling with smooth models, early stopping
   on white drift?
8. HDR and 10-bit displays: what is needed to show and measure HDR patches
   safely (fullscreen HDR window, PQ encoding, system tone mapping,
   luminance claim limits)?

### Area 7 — Cross-phone support and non-RAW fallback
**Current state:** requires RAW_SENSOR + MANUAL_SENSOR on an Android phone
with the app installed (release APK, USB debugging for the link). Phones
without RAW cannot be used. No iOS support.

**Questions:**
1. Is a JPEG fallback viable (e.g. inverse sRGB/tonemap, locked exposure via
   Camera2, EXIF gain/duration, no RAW)? What accuracy could it honestly
   reach, and how should the report label it (probably a lower tier)?
2. Can other transport options replace `adb forward` (Wi-Fi/USB tethering,
   QR pairing, USB serial, companion desktop helper) while keeping local-only
   security? What is the simplest reliable setup on Windows?
3. What minimum device capability should be required: hardware level FULL,
   RAW10/RAW12, manual exposure/sensitivity, `SENSOR_INFO_WHITE_LEVEL`,
   black level pattern? How to handle devices with dynamic black level,
   unusual CFAs, or NoIR/IR-cut quirks?
4. How should different screen technologies (OLED, mini-LED, LCD) alter the
   measurement assumptions and warnings?

### Area 8 — Reliability, protocol, software quality
**Current state:** single client link, JSON lines, no protocol version
check, 25 s per-patch timeout, reports localStorage, dev signatures,
debuggable release APK, no crash recovery mid-session.

**Questions:**
1. How to make the link robust: protocol version handshake and capability
   negotiation, resumable sessions after a disconnect, heartbeat, better
   stale/duplicate reading protection, reconnect logic, session tokens?
2. Should the phone app be a foreground service to survive backgrounding,
   with a wake lock for long sessions? What are the Android 14+ foreground
   service constraints for camera use with the PC app?
3. How to store reports and profiles durably alongside localStorage
   (SQLite/file/IndexedDB, export/import JSON), with schema versioning and
   privacy (no hidden telemetry)?
4. What tests would catch real camera regression (e.g. request keys rejected
   by a device, read-back variance, frame buffer layout, CFA orientations,
   dynamic white level) on a device farm or emulator?
5. What release hardening is needed (non-debuggable release build, R8,
   Play Store policy for RAW camera, keystore handling, Electron code
   signing, updater)?

---

## 10. Rules a proposed solution must keep

1. **Honesty first.** A report claims only what the data supports, and the
   trust level (A/B/C) names what kind of claim it is. Assumptions (white
   point, primaries, linearity, camera response) must be labelled as
   assumptions in reports and exports.
2. **No fake or simulated data in the live path.** The simulator may test
   ideas, but a live report must carry real readings, a log, noise, drift,
   and proof.
3. **Keep the read-back contract.** A measurement is valid only if the phone
   camera confirms exposure, ISO and AE mode, and the PC sees the matching
   patch ID.
4. **Graceful failure.** A failed check or gate says the cause and the next
   action, aborts the session, and saves no report.
5. **No extra paid hardware is assumed** for Level C improvements; any idea
   that needs a reference (known display, chart, spectrophotometer) must be
   clearly placed in a higher trust level or an optional path.
6. **Practical on this stack:** pure TypeScript/Kotlin where possible,
   Android `minSdk 29`, Windows 11, USB `adb forward`, offline operation,
   deterministic tests.
7. **Honour the user's data.** Reports, logs, and profiles stay local.

---

## 11. Quick reference

### Key constants

| Constant | Value | Where |
|---|---|---|
| Phone link port | 8787 (127.0.0.1, adb forward) | LinkServer / main.cjs |
| Bridge version | 1.0.0 | VincentBridge.kt |
| Reading circle | diameter 0.15 × short side (radius 0.075) | FrameStats |
| Trimmed mean | 2 % each side per Bayer position | FrameStats |
| Frame clip flag | > 0.05 % clipped pixels | FrameStats / live.ts |
| `near-floor` flag | any channel mean < 0.005 | CaptureEngine |
| `noisy` flag | `stdErrorPct > 1.0 %` | CaptureEngine |
| Read-back tolerance | exposure `max(1 ms, 5 %)`, ISO `±max(1, 5 %)`, AE = OFF | CaptureEngine |
| Settle frames / stale cap | 2 / 12 | CaptureEngine |
| Frame duration | `max(exposure + 2 ms, 33.33 ms)` | CaptureEngine |
| Frames per patch (live) | 8 | live.ts |
| Live exposure bounds | 4 … 100 ms (start 40 ms) | live.ts |
| Target peak | 0.45 of full scale | live.ts |
| Settle after patch | 320 ms | live.ts |
| Max retries | 4 | live.ts |
| Noise / drift warnings | > 2.0 % / > 3.0 % | live.ts |
| Honesty gate | first white `near-floor` or `max(mean) < 0.004` → abort | live.ts |
| Patch pattern | 11 grey + 8 R + 8 G + 8 B + 1 drift white = 36 | live.ts |
| Profile curve table | 1024 entries | profile.ts |
| `vcgt` | 3 × 256 entries, 16-bit | profile.ts |
| `.cube` | 33³, from 3 channel curves | profile.ts |
| ICC | v2.1.0, mntr, RGB XYZ, D50 PCS, tags desc/cprt/wtpt/chad/rXYZ/gXYZ/bXYZ/rTRC/gTRC/bTRC/vcgt | profile.ts |
| Reports store | `localStorage` `vincent.reports.v1`, newest 15 | store.ts |
| Phone checks dark limit | 0.25 % noise, 24 frames at 8 ms | LiveApp.tsx |
| PC per-patch timeout | 25 s | main.cjs |

### Reference Pixel 7a numbers

Android 17 / SDK 37 · camera 0 back, FULL · RAW_SENSOR 10-bit RGGB ·
4624 × 3472, 4624 × 2608, 2312 × 1736 · white level 1023 ·
ISO 45–8982 · exposure 0.06973–16000 ms · lens 5.4 mm f/1.9 · OIS ·
bridge 1.0.0.

### Key files to read first

- `src/core/live.ts` — the whole live session and Level C diagnostic.
- `android/app/src/main/java/com/benkhodabandeh/vincent/CaptureEngine.kt` —
  camera request, read-back, frame loop.
- `android/app/src/main/java/com/benkhodabandeh/vincent/FrameStats.kt` —
  circle geometry, black/white, Bayer handling.
- `src/core/profile.ts` — curves, ICC, `vcgt`, `.cube`.
- `docs/reference-material-reference.md`, `docs/reference-material-android.md`,
  `docs/reference-material.md` — prior art from the reference reference-material
  apps and what was adopted.

### Glossary

- **Patch:** a uniform colour shown full screen on the display.
- **Reading / signal:** normalised camera R/G/B output for one patch, after
  black subtraction and white-level normalisation.
- **Rate:** signal divided by exposure time in ms (removes the exposure
  factor so patches taken at different exposures can be compared).
- **Level A/B/C:** trust levels — reference-anchored, spectrally modelled,
  unanchored diagnostic (current live build).
- **`vcgt`:** Apple/Windows ICC tag holding per-channel video card gamma
  tables loaded by the OS.
- **AE:** auto exposure. In Vincent it is always off during measurement; the
  PC controls exposure manually per patch.
- **Target peak:** the desired fraction of RAW full scale for the brightest
  channel of a patch (0.45).

---

## 12. Addendum — 30 December 2026, after the external review

The external review ("Vincent Display 1.0.0: review and proposed solutions")
was checked against the code and acted on where the claim held.

### Changes made in this round

1. **Patch colour management.** `force-color-profile=srgb` was already in
   `electron/main.cjs`; it stays.
2. **Gamma ramp guard around the patch window** (`main.cjs`,
   `color-profile.ps1`). Opening the patch window now runs the helper action
   `ramp-clear`: it saves the display's current gamma ramp, sets identity,
   reads the ramp back and reports `rampIdentity`. Closing the window runs
   `ramp-restore`; `before-quit` restores synchronously. Tested on the dev PC:
   `saved=true, identity=true`, restore ok, and the log records each step.
   If Windows refuses the identity ramp the log says the session may measure a
   tone curve Windows still applies.
3. **Channel balance formula** (`live.ts`). Now computed against each
   channel's own full drive with black subtracted, so linear camera crosstalk
   cancels. On the stored 30 Dec readings the number moves from R/G 107.5 %,
   B/G 96.0 % to R/G 102.1 %, B/G 104.8 %. Covered by a crosstalk unit test.
4. **Applied exposure and tighter read-back** (`CaptureEngine.kt`). The
   reading now returns the exposure from the capture result (`exposureMs`
   19.996 ms for a 20 ms request was observed), and the read-back tolerance is
   `max(0.1 ms, 1 %)` (was `max(1 ms, 5 %)`).
5. **Fractional black level** (`FrameStats.kt`, `CaptureEngine.kt`). The
   dynamic black level is kept as a double, not rounded. Unit test added.
6. **Request IDs.** Every measure attempt sends a unique `requestId`; the
   phone echoes it; the PC discards a reply whose ID belongs to an older
   attempt. Verified live: `requestId: "qa:7:1"` came back in the reading.
7. **ICC colorants** (`profile.ts`). Wide-gamut targets no longer write their
   primaries into the Level C profile. The profile always writes assumed sRGB
   primaries and D65 (Bradford to D50) as a labelled assumption; the tone
   curves still follow the target. UI and limits text updated.
8. **Texts and tests:** crosstalk wording in UI/note changed; 133 JS tests and
   13 Kotlin FrameStats tests pass; a new APK was built and installed.

### Step 1 of the review's order of work: decomposition on the stored report

Using the stored 30 Dec 08:39Z report (`vd-live-my9vw72o`, 36 readings, old
50 % square window, exposures 14.5–100 ms):

- **Correction (30 Dec):** the first version of this analysis used a wrong
  matrix inverse and reported `a(white) = [0.758, 0.897, 1.113]`. With a
  correct inverse (white rebuilt from `a` equals the measured white to
  3 × 10⁻¹⁶) the result is `a(white) = [0.9310, 0.9160, 0.9654]`.
- Primary matrix `M` = rates of Red 100 % (42.4 ms), Green 100 % (23 ms),
  Blue 100 % (33.9 ms); condition estimate ≈ 3.79.
- Raw rates: white = 0.01565/0.03067/0.02236; R+G+B = 0.01682/0.03321/0.02350.
  White is 93.1 % / 92.3 % / 95.2 % of the sum of the primaries. So `a(white)`
  sits near the raw ratios, as it must.
- **The additivity error is 6.9 % / 8.4 % / 3.5 % — it still fails the 2 %
  gate.**
- The drift white (patch 35, 11.8 ms) agrees with white 0 within 0.2 %.

**Three-way test on the real panel (30 Dec, Pixel 7a, Panel SDC415D from
Samsung Display — an OLED laptop panel, 3840 × 2400 at 60 Hz):** the phone
link was driven at a fixed 16.69 ms exposure with the patch window in front.
Rates are black-subtracted; white is rebuilt from `a` to 2 × 10⁻¹⁶.

1. **Full screen, fixed exposure 16.7 ms.**
   `a(white) = [0.9266, 0.9168, 0.9676]` (start) and `[0.9323, 0.9178,
   0.9670]` (drift white). Error 6.7–8.3 %. Raw white/(R+G+B) =
   0.9273 / 0.9241 / 0.9533. **Gap open.**
2. **Same exposure, 960 × 960 px white window at centre on black (10 % of
   the screen area).** `a(white) = [0.9375, 0.9324, 0.9654]` and
   `[0.9377, 0.9322, 0.9642]`. Error 3.5–6.8 %. The gap narrows a little but
   **does not close**. A 10 % window has almost no area-based power limiting,
   so OLED full-screen power limiting is not the main cause. The centre of
   the 10 % window reads 1–2 % brighter than the full-screen patch.
3. **Exposure linearity, full-screen white (8.3 to 25 ms, unclipped).** Rate
   stays within ±0.5 % over 12.5–25 ms and is 0.9 % lower at 8.29 ms. Above
   25 ms the green channel clips (flagged); clipped rows are not used. The
   camera is linear with exposure to about 1 %, so camera exposure response
   is not the cause of a 7 % gap.

What remains as a cause: spectral non-additivity of the panel (for example a
white OLED with colour filters, where full white differs from the sum of the
three primaries) and/or the phone camera's spectral response. That is real
colour behaviour, not an exposure fault, so a 2 % additivity gate cannot be
met by capture changes on this hardware. The review's fallback applies:
when the decomposition fails its gate, correct all channels with the grey
curve and say so.

**Additivity warning in reports.** `live.ts` now checks additivity on every
live session (rates, black subtracted, white rebuilt as a self-check). When
the largest error is over 2 % the report carries a warning that names the
three percentages and says the curve shapes are provisional. Unit test:
`warns when full white is below the sum of the full red, green and blue
drives`.

**Crash-safe ramp guard.** The saved ramp and display ID are written to
`<userData>/ramp-guard.json` when the identity ramp is applied. Verified by
force-killing Electron during a patch session: both files stayed on disk; the
next start logged `gamma ramp restored from the crash recovery file` and
removed both files.

### Not done yet from the review

PCHIP curve inversion and the 2, 15, 25, 70, 80 % knots; gamma per level and
inverse-variance weighting; black subtraction in the grey curve; offset term
from an exposure sweep; exposure quantised to the refresh period and raised
ceiling; exposure prediction from the patch signal; mandatory linearity,
placement and ambient checks on the real phone; fixed shuffled pattern with
periodic whites and drift interpolation; decomposition-based curves with
additivity gate; verification pass after install; refinement pass; Windows
Auto Color Management/HDR detection, ramp read-back after `SetDeviceGammaRamp`
in the colour helper, 1D LUT export and "do not stack .cube on vcgt" note;
report files as versioned JSON; Level B camera matrix; non-debuggable release
and keystore move.
