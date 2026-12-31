/**
 * Level C profile (tone and channel balance).
 *
 * Builds a calibration from a live Level C diagnostic (phone camera, RAW, no
 * reference anchor). The profile carries only what the measurement can
 * support:
 *
 *  - tone: the measured gray response relative to the display native white
 *    is inverted against the target tone curve into a signal → signal
 *    correction curve;
 *  - channel balance: the tone response of the red, green and blue channels
 *    is measured from their own ramps (the other two channels are off), so
 *    each channel can get its own correction curve. The camera channel gain
 *    and spectral sensitivity cancel out of the curve shape. Per-channel
 *    curves are used only when the full-drive additivity gate passed; when it
 *    failed or could not be checked, every channel uses the gray curve and
 *    the profile says so;
 *  - the ICC profile describes the Level C display after that correction:
 *    sRGB primaries and D65 white (adapted to D50) written as a labelled
 *    assumption, plus the target tone curves, and embeds the three correction
 *    curves as Apple `vcgt` tables. The target's own primaries are NOT
 *    written: with a wide-gamut target on a smaller panel that would declare
 *    a gamut the display does not have;
 *  - a 1D `.cube` LUT (`writeProfileCube1D`) holds the same per-channel
 *    correction for apps with LUT support. It must not be stacked on the ICC
 *    `vcgt` or the Windows display calibration, because that applies the same
 *    correction twice. `writeProfileCube` is kept for apps that only load 3D
 *    LUTs.
 *
 * What it deliberately does NOT do at Level C:
 *  - no white point or gamut correction: grays track the native white of the
 *    display. A phone camera has no colour calibration, so white point,
 *    primaries and absolute colour are the target assumptions, not measured;
 *  - no absolute claims: no ΔE, no cd/m², no gamut, no certification.
 */
import {
  bt1886Eval,
  bt1886Params,
  bradfordMatrix,
  deltaE2000Xyz,
  linearToSrgb,
  rgbToXyzMatrix,
  srgbToLinear,
  xyToXYZ,
  type XY,
} from './color';
import { buildLut3D, writeCube3D } from './lut';
import { clamp, clamp01, matInv, matMul, matVec, type Mat3, type Vec3 } from './math';
import { TARGETS, targetPrimaries, type TargetSpec } from './targets';
import { ADDITIVITY_LIMIT_PCT, type AdditivityResult, type ChannelKey, type SessionResult } from './session';
import type { ColourReport } from './camera-colour';

/** Number of entries in the correction curves. */
export const PROFILE_TABLE_SIZE = 1024;
/** Number of entries per channel in the ICC `vcgt` table (8-bit input). */
export const VCGT_ENTRIES = 256;
/** Default additivity limit when a report does not carry one (percent of white). */
export const DEFAULT_ADDITIVITY_LIMIT_PCT = ADDITIVITY_LIMIT_PCT;
/** Entries in the exported 1D `.cube` LUT. */
export const CUBE_1D_SIZE = 4096;

const D50_XY: XY = { x: 0.3457, y: 0.3585 };
const D50_XYZ: Vec3 = [0.9642, 1.0, 0.8249];

export const PROFILE_LIMITS_TEXT =
  'Level C profile: the black-subtracted gray tone response is computed from the measurement. Per-channel curves are used only when full-drive additivity passed; when it failed or could not be checked, all three channels use the gray curve. Grays track the native white of the display. The sRGB primaries and D65 white in this profile are a labelled assumption, not measured; the tone curves follow the chosen target. White point, gamut and absolute colour (ΔE, cd/m²) are not measured or corrected: a phone camera has no colour calibration. Not certified.';

/** Result of a Windows Color Management helper call (Electron main → renderer). */
export interface ColorProfileResult {
  ok: boolean;
  action?: string;
  error?: string;
  steps?: string[];
  scope?: string;
  defaultBefore?: string | null;
  defaultProfile?: string | null;
  isDefault?: boolean;
  /** The saved ramp was read back after loading it and matches the profile within one code. */
  rampVerified?: boolean;
  rampApplied?: boolean;
  rampSaved?: boolean;
  rampRead?: boolean;
  rampIdentity?: boolean;
  rampError?: number;
  installedPath?: string;
  elevated?: boolean;
  perUser?: boolean;
  perUserBefore?: boolean | null;
  calibrationManagement?: number | string | null;
  colorDir?: string;
  display?: { gdiName?: string; friendly?: string; deviceKey?: string; x?: number; y?: number; width?: number; height?: number; primary?: boolean };
}

export interface ToneKnot {
  signal: number;
  rel: number;
}

export interface LevelCProfile {
  displayName: string;
  sessionId: string;
  createdAt: string;
  targetId: string;
  targetName: string;
  /** Target tone curve kind (srgb, gamma or bt1886). */
  targetCurve: 'srgb' | 'gamma' | 'bt1886';
  gamma: number;
  /** Target id used for the ICC colorants. Defaults to 'srgb' (Level C assumption). */
  colorantTargetId?: string;
  /** Measured native gray response relative to native white. Sorted, monotone, starts at white 1. */
  native: ToneKnot[];
  /** Measured native response of each display channel (R, G, B) relative to full drive. Empty = not measured. */
  nativeChannels: [ToneKnot[], ToneKnot[], ToneKnot[]];
  /** Signal → signal gray correction curve (display luminance). */
  curve: Float64Array;
  /** Signal → signal correction curve for each display channel (R, G, B). */
  curves: [Float64Array, Float64Array, Float64Array];
  /** Channels whose tone response was measured reliably in this session. */
  measuredChannels: ChannelKey[];
  /**
   * Channels whose own measured curve is actually used for correction. This is
   * a subset of measuredChannels: per-channel curves are used only when the
   * full-drive additivity gate passed.
   */
  usedChannels: ChannelKey[];
  /**
   * Why some or all channels use the gray curve instead of their own measured
   * curve. Null only when all three channels use their own measured curves.
   */
  channelFallbackReason: string | null;
  /** Full-drive additivity check from the session, if one was available. */
  additivity: AdditivityResult | null;
  /** True when at least one channel uses its own measured curve. False = the gray curve is used for all channels. */
  perChannel: boolean;
  /** Largest boost / cut that the gray correction curve asks for between 5% and 100% signal. */
  maxBoost: number;
  maxCut: number;
  /** Mid-tone gain and min / max gain of each channel curve between 5% and 100% signal (R, G, B). */
  channelMidGain: [number, number, number];
  channelMinGain: [number, number, number];
  channelMaxGain: [number, number, number];
}

/** Target tone response relative to white: signal → linear fraction. */
export function targetResponse(profile: Pick<LevelCProfile, 'targetCurve' | 'gamma'>, v: number): number {
  const s = clamp01(v);
  switch (profile.targetCurve) {
    case 'srgb':
      return srgbToLinear(s);
    case 'gamma':
      return Math.pow(s, profile.gamma);
    case 'bt1886':
      return bt1886Eval(bt1886Params(1, 0, 2.4), s);
  }
}

/* ---- Monotone cubic (PCHIP) interpolation of the measured knots ---- */

interface Pchip {
  x: number[];
  y: number[];
  /** Derivative at each knot. */
  m: number[];
}

/**
 * Fritsch–Carlson (PCHIP) slopes for a non-decreasing knot list. The
 * interpolant is monotone, C1, and never overshoots the measured points, so
 * the inverted curve cannot introduce banding reversals between knots.
 */
function pchipSlopes(x: number[], y: number[]): number[] {
  const n = x.length;
  const m = new Array<number>(n).fill(0);
  if (n < 2) return m;
  const h: number[] = [];
  const s: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const hi = x[i + 1] - x[i];
    h.push(hi);
    s.push(hi > 0 ? (y[i + 1] - y[i]) / hi : 0);
  }
  if (n === 2) {
    m[0] = s[0];
    m[1] = s[0];
    return m;
  }
  const sameSign = (a: number, b: number) => (a > 0 && b > 0) || (a < 0 && b < 0);
  // One-sided three-point end slope, limited so the end interval stays monotone.
  const endSlope = (h0: number, h1: number, s0: number, s1: number): number => {
    if (!(h0 > 0) || !(h1 > 0)) return 0;
    let d = ((2 * h0 + h1) * s0 - h0 * s1) / (h0 + h1);
    if (!sameSign(d, s0)) d = 0;
    else if (!sameSign(s0, s1) && Math.abs(d) > 3 * Math.abs(s0)) d = 3 * s0;
    return d;
  };
  m[0] = endSlope(h[0], h[1], s[0], s[1]);
  m[n - 1] = endSlope(h[n - 2], h[n - 3], s[n - 2], s[n - 3]);
  for (let i = 1; i < n - 1; i++) {
    if (!(h[i] > 0) || !(h[i - 1] > 0) || !sameSign(s[i - 1], s[i])) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / s[i - 1] + w2 / s[i]);
    }
  }
  return m;
}

function pchipFromKnots(pts: ToneKnot[]): Pchip {
  const x = pts.map((p) => p.signal);
  const y = pts.map((p) => clamp01(p.rel));
  return { x, y, m: pchipSlopes(x, y) };
}

/** Evaluate a monotone PCHIP on [0, 1]; flat outside the knot range. */
function evalPchip(c: Pchip, v: number): number {
  const { x, y, m } = c;
  const n = x.length;
  const t = clamp01(v);
  if (n === 0) return t;
  if (n === 1 || t <= x[0]) return clamp01(y[0]);
  if (t >= x[n - 1]) return clamp01(y[n - 1]);
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (x[mid] <= t) lo = mid;
    else hi = mid;
  }
  const h = x[hi] - x[lo];
  if (!(h > 0)) return clamp01(y[hi]);
  const u = (t - x[lo]) / h;
  const u2 = u * u;
  const u3 = u2 * u;
  const val =
    (2 * u3 - 3 * u2 + 1) * y[lo] +
    (u3 - 2 * u2 + u) * h * m[lo] +
    (-2 * u3 + 3 * u2) * y[hi] +
    (u3 - u2) * h * m[hi];
  return clamp(val, Math.min(y[lo], y[hi]), Math.max(y[lo], y[hi]));
}

/** Response described by a knot list (monotone cubic PCHIP through the knots). */
function knotsResponse(pts: ToneKnot[], v: number): number {
  if (pts.length === 0) return clamp01(v);
  return evalPchip(pchipFromKnots(pts), v);
}

/** Measured native gray response relative to native white (monotone cubic PCHIP). */
export function grayResponse(profile: Pick<LevelCProfile, 'native'>, v: number): number {
  return knotsResponse(profile.native, v);
}

/** Sample a curve table (0..1 signal → 0..1 signal). */
function sampleTable(table: Float64Array, v: number): number {
  const n = table.length - 1;
  const x = clamp01(v) * n;
  const i = Math.min(Math.floor(x), n - 1);
  const t = x - i;
  return table[i] + (table[i + 1] - table[i]) * t;
}

/**
 * Correction signal for a target signal: the signal the display needs to hit the
 * target tone. Without a channel argument the gray curve is used. Pass 0, 1 or 2
 * for the red, green or blue channel curve.
 */
export function correctionFor(profile: Pick<LevelCProfile, 'curve' | 'curves'>, v: number, channel?: 0 | 1 | 2): number {
  return sampleTable(channel === undefined ? profile.curve : profile.curves[channel], v);
}

/**
 * Invert a measured response: find the signal s with response(s) = target.
 * The response is monotone (PCHIP through the knots), so bisection inside the
 * bracketing knot interval is exact to ~1e-9 and never leaves the measured
 * range. Returns 0 when the target is at or below the measured black floor,
 * and 1 at white.
 */
function invertResponse(c: Pchip, target: number): number {
  if (target <= 0) return 0;
  if (target >= 1) return 1;
  const { x, y } = c;
  const n = x.length;
  if (n === 0) return clamp01(target);
  if (target <= y[0]) return 0;
  let i = 1;
  while (i < n && y[i] < target) i++;
  if (i >= n) return 1;
  // y[i - 1] < target <= y[i], so the response is strictly increasing here.
  let lo = x[i - 1];
  let hi = x[i];
  for (let k = 0; k < 48; k++) {
    const mid = 0.5 * (lo + hi);
    if (evalPchip(c, mid) < target) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** Sort knots, merge equal signals, normalise white to 1 and enforce a non-decreasing response. */
function normalizeKnots(points: Array<{ signal: number; rel: number }>, normalizeByWhite: boolean): ToneKnot[] {
  const raw = points
    .filter((p) => Number.isFinite(p.signal) && Number.isFinite(p.rel))
    .map((p) => ({ signal: clamp01(p.signal), rel: Math.max(0, p.rel) }))
    .sort((a, b) => a.signal - b.signal);
  const native: ToneKnot[] = [];
  for (const p of raw) {
    if (native.length && Math.abs(native[native.length - 1].signal - p.signal) < 1e-9) native[native.length - 1] = p;
    else native.push({ ...p });
  }
  const white = native.find((p) => p.signal >= 1 - 1e-9);
  const norm = normalizeByWhite && white && white.rel > 0 ? white.rel : 1;
  if (!white) native.push({ signal: 1, rel: 1 });
  for (const p of native) p.rel = clamp(p.rel / norm, 0, 1);
  native[native.length - 1].rel = 1;
  let peak = 0;
  for (const p of native) {
    p.rel = Math.max(p.rel, peak);
    peak = p.rel;
  }
  if (native[native.length - 1].rel < 1) native[native.length - 1].rel = 1;
  return native;
}

/**
 * Signal → signal curve that inverts a measured response to the target tone
 * curve. `gain` (0..1) is a linear channel gain for white-point balance: the
 * channel then aims at gain × target, so its full-drive output is attenuated.
 */
function buildCurve(knots: ToneKnot[], base: Pick<LevelCProfile, 'targetCurve' | 'gamma'>, gain = 1): Float64Array {
  const n = PROFILE_TABLE_SIZE;
  const curve = new Float64Array(n);
  const native = pchipFromKnots(knots);
  for (let i = 0; i < n; i++) {
    const v = i / (n - 1);
    const t = clamp(gain * targetResponse(base, v), 0, 1);
    curve[i] = i === 0 ? 0 : invertResponse(native, t);
  }
  // The inverse of a monotone response is monotone; enforce it against numerical noise.
  for (let i = 1; i < n; i++) if (curve[i] < curve[i - 1]) curve[i] = curve[i - 1];
  if (gain >= 1) curve[n - 1] = 1;
  return curve;
}

function curveGain(curve: Float64Array): { mid: number; min: number; max: number } {
  let min = Infinity;
  let max = 0;
  for (let i = 5; i <= 100; i++) {
    const v = i / 100;
    const g = sampleTable(curve, v) / v;
    if (g < min) min = g;
    if (g > max) max = g;
  }
  return { mid: sampleTable(curve, 0.5) / 0.5, min, max };
}

const CHANNEL_ORDER: ChannelKey[] = ['r', 'g', 'b'];

/** Build the Level C profile from a diagnostic result. Returns null if the result has no diagnostic data. */
export function buildLevelCProfile(result: SessionResult): LevelCProfile | null {
  if (result.verdict !== 'diagnostic' || !result.diagnostic) return null;
  const target = TARGETS.find((t) => t.id === result.target.id);
  if (!target || target.hdr) return null;
  return buildProfileCore(result, target, [1, 1, 1]);
}

/** Shared builder: measured tone and channel balance inverted to one target, per-channel linear gains, optional target colorants. */
function buildProfileCore(
  result: SessionResult,
  target: TargetSpec,
  channelGains: [number, number, number],
  colorantTargetId?: string,
): LevelCProfile | null {
  if (result.verdict !== 'diagnostic' || !result.diagnostic) return null;
  if (target.hdr) return null;
  const grayPoints = result.diagnostic.points.filter((p) => Number.isFinite(p.signal) && Number.isFinite(p.rel));
  if (grayPoints.length < 4) return null;

  const native = normalizeKnots(grayPoints, true);
  const base = {
    targetId: target.id,
    targetName: target.name,
    targetCurve: target.curve as LevelCProfile['targetCurve'],
    gamma: target.gamma,
    native,
  };
  const curve = buildCurve(native, base);

  // Per-channel curves from the red, green and blue ramps. They are only used
  // when the display channels add at full drive: if R 100% + G 100% + B 100%
  // does not rebuild white (beyond the tolerance), the ramps measure power
  // limiting / spectral interaction rather than independent channel tone, so
  // applying them would amplify the error. In that case every channel uses the
  // gray curve and the profile says why.
  const additivity: AdditivityResult | null = result.diagnostic.additivity ?? null;
  // A stale or edited report must never be able to loosen the gate: an explicit
  // limit below the default is honoured, a larger one is capped at the default.
  const reportedLimit =
    additivity && Number.isFinite(additivity.limitPct) && additivity.limitPct > 0 ? additivity.limitPct : DEFAULT_ADDITIVITY_LIMIT_PCT;
  const addLimit = Math.min(reportedLimit, DEFAULT_ADDITIVITY_LIMIT_PCT);
  const additivityPassed =
    additivity !== null &&
    additivity.passed === true &&
    Array.isArray(additivity.a) &&
    additivity.a.length === 3 &&
    additivity.a.every((v) => Number.isFinite(v) && v > 0) &&
    Number.isFinite(additivity.devPct) &&
    additivity.devPct >= 0 &&
    additivity.devPct <= addLimit;

  const empty: ToneKnot[] = [];
  const nativeChannels: [ToneKnot[], ToneKnot[], ToneKnot[]] = [empty, empty, empty];
  const curves: [Float64Array, Float64Array, Float64Array] = [curve, curve, curve];
  const measuredChannels: ChannelKey[] = [];
  const usedChannels: ChannelKey[] = [];
  const tone = result.diagnostic.channelTone ?? [];
  for (let ch = 0; ch < 3; ch++) {
    const key = CHANNEL_ORDER[ch];
    const gain = channelGains[ch];
    const t = tone.find((x) => x.channel === key);
    if (!t || !t.reliable || t.points.length < 4) {
      curves[ch] = gain === 1 ? curve : buildCurve(native, base, gain);
      continue;
    }
    const knots = normalizeKnots([{ signal: 0, rel: 0 }, ...t.points], false);
    if (knots.length < 4) {
      curves[ch] = gain === 1 ? curve : buildCurve(native, base, gain);
      continue;
    }
    nativeChannels[ch] = knots;
    measuredChannels.push(key);
    if (additivityPassed) {
      curves[ch] = buildCurve(knots, base, gain);
      usedChannels.push(key);
    } else {
      curves[ch] = gain === 1 ? curve : buildCurve(native, base, gain);
    }
  }

  const channelNames: Record<ChannelKey, string> = { r: 'red', g: 'green', b: 'blue' };
  let channelFallbackReason: string | null = null;
  if (!additivityPassed) {
    const head = additivity
      ? `Full-drive additivity check failed: full white deviates from the full red + green + blue sum by up to ${(
          Number.isFinite(additivity.devPct) ? additivity.devPct : 0
        ).toFixed(1)}% (limit ${addLimit.toFixed(1)}%).`
      : 'Full-drive additivity could not be checked in this session.';
    const measured =
      measuredChannels.length > 0
        ? ` The ${measuredChannels.map((c) => channelNames[c]).join(', ')} ramp${measuredChannels.length === 1 ? ' was' : 's were'} measured, but those curves are not trusted.`
        : '';
    channelFallbackReason = `${head}${measured} All three channels use the gray curve instead of per-channel curves.`;
  } else if (usedChannels.length < 3) {
    const missing = CHANNEL_ORDER.filter((c) => !usedChannels.includes(c));
    channelFallbackReason =
      measuredChannels.length === 0
        ? 'No per-channel ramp measurement was available, so all three channels use the gray curve.'
        : `No reliable ramp measurement for the ${missing.map((c) => channelNames[c]).join(', ')} channel${
            missing.length === 1 ? '' : 's'
          }, so ${missing.length === 1 ? 'it uses' : 'they use'} the gray curve.`;
  }

  const grayGain = curveGain(curve);
  const gains = curves.map(curveGain);

  return {
    displayName: result.display.name,
    sessionId: result.id,
    createdAt: result.createdAt,
    ...(colorantTargetId ? { colorantTargetId } : {}),
    ...base,
    nativeChannels,
    curve,
    curves,
    measuredChannels,
    usedChannels,
    channelFallbackReason,
    additivity,
    perChannel: usedChannels.length > 0,
    maxBoost: grayGain.max,
    maxCut: grayGain.min,
    channelMidGain: [gains[0].mid, gains[1].mid, gains[2].mid],
    channelMinGain: [gains[0].min, gains[1].min, gains[2].min],
    channelMaxGain: [gains[0].max, gains[1].max, gains[2].max],
  };
}

/* ------------------------------------------------------------------ */
/* Optional preview helpers                                            */
/* ------------------------------------------------------------------ */

/**
 * 256-entry display-space lookup tables for the sample preview, one per channel
 * (R, G, B). before = measured native response, after = with correction (the target).
 */
export function previewTables(profile: LevelCProfile): {
  before: [Uint8Array, Uint8Array, Uint8Array];
  after: [Uint8Array, Uint8Array, Uint8Array];
} {
  const after = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    // Encode linear light with the sRGB OETF so the pixels can be drawn on any screen.
    after[i] = Math.round(clamp01(linearToSrgb(targetResponse(profile, i / 255))) * 255);
  }
  const before = [0, 1, 2].map((ch) => {
    const table = new Uint8Array(256);
    const knots = profile.nativeChannels[ch as 0 | 1 | 2];
    for (let i = 0; i < 256; i++) {
      const v = i / 255;
      const rel = knots.length > 1 ? knotsResponse(knots, v) : grayResponse(profile, v);
      table[i] = Math.round(clamp01(linearToSrgb(rel)) * 255);
    }
    return table;
  }) as [Uint8Array, Uint8Array, Uint8Array];
  return { before, after: [after, after, after] };
}

/** 256-entry 16-bit calibration tables for the ICC `vcgt` tag, one per channel (R, G, B). */
export function vcgtTables(profile: Pick<LevelCProfile, 'curves'>): [Uint16Array, Uint16Array, Uint16Array] {
  const table = (curve: Float64Array) => {
    const out = new Uint16Array(VCGT_ENTRIES);
    for (let i = 0; i < VCGT_ENTRIES; i++) {
      out[i] = Math.round(clamp01(sampleTable(curve, i / (VCGT_ENTRIES - 1))) * 65535);
    }
    return out;
  };
  return [table(profile.curves[0]), table(profile.curves[1]), table(profile.curves[2])];
}

/**
 * Gamma ramp file for the Windows helper: 768 little-endian uint16 values
 * (256 red, then 256 green, then 256 blue) from the profile's vcgt tables.
 */
export function rampFileBytes(profile: Pick<LevelCProfile, 'curves'>): Uint8Array {
  const [r, g, b] = vcgtTables(profile);
  const out = new Uint8Array(768 * 2);
  const view = new DataView(out.buffer);
  const all = [r, g, b];
  for (let ch = 0; ch < 3; ch++) for (let i = 0; i < VCGT_ENTRIES; i++) view.setUint16((ch * VCGT_ENTRIES + i) * 2, all[ch][i], true);
  return out;
}

/* ------------------------------------------------------------------ */
/* .cube export                                                        */
/* ------------------------------------------------------------------ */

export const CUBE_SIZE = 33;

/** Stacking warning written into exported LUTs and shown in the UI. */
export const LUT_STACKING_WARNING =
  'Do not stack this .cube on the ICC vcgt or Windows display calibration: they apply the same tone correction, so loading both corrects twice. Use the .cube instead of the ICC calibration, not on top of it.';

export function writeProfileCube(profile: LevelCProfile, size = CUBE_SIZE): string {
  const lut = buildLut3D(size, (r, g, b) => [
    sampleTable(profile.curves[0], r),
    sampleTable(profile.curves[1], g),
    sampleTable(profile.curves[2], b),
  ]);
  const title = `Vincent Display ${profile.displayName} ${profile.targetName} Level C tone`.replace(/"/g, "'").slice(0, 60);
  return writeCube3D(lut, { title, size });
}

/**
 * Write a 1D `.cube` LUT with one entry per input level; each line holds the
 * corrected R, G and B output for that level. This is the format players and
 * grading tools expect for a per-channel calibration curve. A 1D LUT has a
 * single input, so every entry uses the same input level for the three
 * channels (the same data as the ICC `vcgt` tables, at 4096 entries).
 */
export function writeProfileCube1D(profile: LevelCProfile, size = CUBE_1D_SIZE): string {
  const requested = Number.isFinite(size) ? Math.floor(size) : CUBE_1D_SIZE;
  const n = Math.max(2, Math.min(65536, requested));
  const title = `Vincent Display ${profile.displayName} ${profile.targetName} Level C tone 1D`.replace(/"/g, "'").slice(0, 60);
  const lines: string[] = [];
  lines.push(`TITLE "${title}"`);
  lines.push('# Created by Vincent Display');
  lines.push(`# ${LUT_STACKING_WARNING}`);
  lines.push(`LUT_1D_SIZE ${n}`);
  lines.push('DOMAIN_MIN 0.000000 0.000000 0.000000');
  lines.push('DOMAIN_MAX 1.000000 1.000000 1.000000');
  for (let i = 0; i < n; i++) {
    const v = i / (n - 1);
    const r = clamp01(sampleTable(profile.curves[0], v));
    const g = clamp01(sampleTable(profile.curves[1], v));
    const b = clamp01(sampleTable(profile.curves[2], v));
    lines.push(`${r.toFixed(6)} ${g.toFixed(6)} ${b.toFixed(6)}`);
  }
  return lines.join('\n') + '\n';
}

/* ------------------------------------------------------------------ */
/* ICC v2 display profile                                              */
/* ------------------------------------------------------------------ */

export interface IccOptions {
  /** Profile description shown in color management tools. */
  description: string;
  /** Copyright / limits text. */
  copyright?: string;
  /** 4-character creator signature (default 'VDSP'). */
  creator?: string;
  /** Creation time (default: profile.createdAt). */
  createdAt?: Date;
}

/** ICC s15Fixed16Number. */
function s15f16(v: number): number {
  return Math.round(v * 65536);
}

class ByteWriter {
  private buf: Uint8Array;
  private view: DataView;
  private pos = 0;

  constructor(size: number) {
    this.buf = new Uint8Array(size);
    this.view = new DataView(this.buf.buffer);
  }

  u8(v: number): this {
    this.view.setUint8(this.pos, v & 0xff);
    this.pos += 1;
    return this;
  }

  u16(v: number): this {
    this.view.setUint16(this.pos, v & 0xffff, false);
    this.pos += 2;
    return this;
  }

  u32(v: number): this {
    this.view.setUint32(this.pos, v >>> 0, false);
    this.pos += 4;
    return this;
  }

  i32(v: number): this {
    this.view.setInt32(this.pos, v | 0, false);
    this.pos += 4;
    return this;
  }

  sig(s: string): this {
    for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i));
    return this;
  }

  bytes(b: Uint8Array): this {
    this.buf.set(b, this.pos);
    this.pos += b.length;
    return this;
  }

  zeros(n: number): this {
    this.pos += n;
    return this;
  }

  pad4(): this {
    while (this.pos % 4 !== 0) this.u8(0);
    return this;
  }

  get length(): number {
    return this.pos;
  }

  done(): Uint8Array {
    return this.buf;
  }
}

function block(size: number, fill: (w: ByteWriter) => void): Uint8Array {
  const w = new ByteWriter(size);
  fill(w);
  return w.done();
}

function xyzBlock(xyz: Vec3): Uint8Array {
  return block(20, (w) => {
    w.sig('XYZ ').u32(0);
    w.i32(s15f16(xyz[0])).i32(s15f16(xyz[1])).i32(s15f16(xyz[2]));
  });
}

/** ICC v2 desc/cprt text must be 7-bit ASCII; fold common symbols instead of blanking them. */
function iccAscii(text: string): string {
  return text
    .replace(/ΔE/g, 'dE')
    .replace(/Δ/g, 'Delta ')
    .replace(/²/g, '2')
    .replace(/γ/g, 'gamma')
    .replace(/≈/g, '~')
    .replace(/±/g, '+/-')
    .replace(/[–—]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/·/g, '-')
    .replace(/×/g, 'x')
    .replace(/µ/g, 'u')
    .replace(/[^\x20-\x7e]/g, ' ');
}

function descBlock(text: string): Uint8Array {
  // v2 textDescriptionType: ASCII part, empty Unicode part, empty ScriptCode part, 67-byte Macintosh part.
  const ascii = iccAscii(text).slice(0, 300);
  const size = 12 + ascii.length + 1 + 8 + 2 + 1 + 67;
  return block(size, (w) => {
    w.sig('desc').u32(0);
    w.u32(ascii.length + 1).bytes(Uint8Array.from(ascii, (c) => c.charCodeAt(0))).u8(0);
    w.u32(0); // Unicode language code
    w.u32(0); // Unicode count
    w.u16(0); // ScriptCode code
    w.u8(0); // Macintosh count
    w.zeros(67);
  });
}

function textBlock(text: string): Uint8Array {
  const ascii = iccAscii(text).slice(0, 1000);
  return block(8 + ascii.length + 1, (w) => {
    w.sig('text').u32(0).bytes(Uint8Array.from(ascii, (c) => c.charCodeAt(0))).u8(0);
  });
}

/** curveType with a 16-bit table. */
function curveBlock(values: Uint16Array): Uint8Array {
  return block(12 + values.length * 2, (w) => {
    w.sig('curv').u32(0).u32(values.length);
    for (let i = 0; i < values.length; i++) w.u16(values[i]);
  });
}

function chadBlock(m: Mat3): Uint8Array {
  return block(44, (w) => {
    w.sig('sf32').u32(0);
    for (let i = 0; i < 9; i++) w.i32(s15f16(m[i]));
  });
}

/**
 * Apple `vcgt` tag with three 256-entry 16-bit tables (R, G, B).
 * Layout (big-endian): 'vcgt' signature (4), reserved (4), gamma type u32
 * (0 = table, 1 = formula), channel count u16 (3), entry count u16, entry
 * size u16 (2), then the channel tables. The gamma type must be a u32: writing
 * it as a u16 (or as 1 for a table) produces a header Windows and the standard
 * vcgt loaders cannot parse, so the calibration curve is silently ignored.
 */
function vcgtBlock(r: Uint16Array, g: Uint16Array, b: Uint16Array): Uint8Array {
  const count = r.length;
  return block(18 + count * 2 * 3, (w) => {
    w.sig('vcgt').u32(0);
    w.u32(0); // gamma type: 0 = table
    w.u16(3).u16(count).u16(2); // 3 channels, entry count, 2 bytes per entry
    for (const table of [r, g, b]) for (let i = 0; i < count; i++) w.u16(table[i]);
  });
}

export interface IccGeometry {
  /** sRGB primaries + D65, adapted to the D50 PCS, as column XYZ colorants (labelled assumption). */
  colorants: [Vec3, Vec3, Vec3];
  chad: Mat3;
}

/**
 * D50-adapted colorants for the assumed sRGB primaries and D65 white.
 * Level C does not measure primaries. Writing the target's own primaries
 * (e.g. Adobe RGB or P3) would declare a gamut the panel may not have, so the
 * profile always uses sRGB as the labelled assumption. The tone curves are
 * still the chosen target's.
 */
export function iccGeometry(profile: Pick<LevelCProfile, 'targetId' | 'colorantTargetId'>): IccGeometry {
  // Level C has no measured primaries and always declares the sRGB assumption.
  // A calibrated profile sets colorantTargetId to the target it was calibrated to.
  if (!profile.colorantTargetId) return geometryForTarget('srgb');
  return geometryForTarget(profile.colorantTargetId);
}

function geometryForTarget(targetId: string): IccGeometry {
  const target = TARGETS.find((t) => t.id === targetId && !t.hdr) ?? TARGETS.find((t) => t.id === 'srgb');
  if (!target) throw new Error('The target primaries are missing.');
  const m = rgbToXyzMatrix(targetPrimaries(target));
  const chad = bradfordMatrix(target.white, D50_XY);
  const a = matMul(chad, m);
  const col = (i: 0 | 1 | 2): Vec3 => [a[i], a[3 + i], a[6 + i]];
  return { colorants: [col(0), col(1), col(2)], chad };
}

/**
 * Write an ICC v2.1 display profile (matrix/TRC, RGB → XYZ, PCS D50).
 * Colorants: sRGB primaries adapted to D50 (labelled assumption, not measured).
 * TRC: target tone curve (the display response after the correction).
 * vcgt: the measured correction curves, one per channel (R, G, B).
 */
export function writeIccProfile(profile: LevelCProfile, opts: IccOptions): Uint8Array {
  const { colorants, chad } = iccGeometry(profile);
  const created = opts.createdAt ?? new Date(profile.createdAt);
  const safeDate = Number.isNaN(created.getTime()) ? new Date() : created;

  // TRC: device signal → linear (target curve), 1024 entries.
  const trc = new Uint16Array(PROFILE_TABLE_SIZE);
  for (let i = 0; i < PROFILE_TABLE_SIZE; i++) {
    trc[i] = Math.round(clamp01(targetResponse(profile, i / (PROFILE_TABLE_SIZE - 1))) * 65535);
  }
  // Calibration curves for the GPU (vcgt): signal → signal, one per channel.
  const [calR, calG, calB] = vcgtTables(profile);

  const trcData = curveBlock(trc);
  const tags: Array<{ sig: string; data: Uint8Array }> = [
    { sig: 'desc', data: descBlock(opts.description) },
    { sig: 'cprt', data: textBlock(opts.copyright ?? PROFILE_LIMITS_TEXT) },
    { sig: 'wtpt', data: xyzBlock(D50_XYZ) },
    { sig: 'chad', data: chadBlock(chad) },
    { sig: 'rXYZ', data: xyzBlock(colorants[0]) },
    { sig: 'gXYZ', data: xyzBlock(colorants[1]) },
    { sig: 'bXYZ', data: xyzBlock(colorants[2]) },
    { sig: 'rTRC', data: trcData },
    { sig: 'gTRC', data: trcData },
    { sig: 'bTRC', data: trcData },
    { sig: 'vcgt', data: vcgtBlock(calR, calG, calB) },
  ];
  const bySig = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  tags.sort((a, b) => bySig(a.sig, b.sig));

  // Tag data blocks are stored once per distinct block (rTRC/gTRC/bTRC share one).
  const headerSize = 128;
  const tableSize = 4 + tags.length * 12;
  const offsets = new Map<Uint8Array, number>();
  let cursor = headerSize + tableSize;
  const aligned = (n: number) => (n + 3) & ~3;
  const blocks: Array<{ data: Uint8Array; offset: number }> = [];
  for (const tag of tags) {
    const existing = offsets.get(tag.data);
    if (existing !== undefined) continue;
    const offset = aligned(cursor);
    offsets.set(tag.data, offset);
    blocks.push({ data: tag.data, offset });
    cursor = offset + aligned(tag.data.length);
  }
  const total = cursor;

  const w = new ByteWriter(total);
  // ---- header ----
  w.u32(total); // 0 profile size
  w.sig('none'); // 4 preferred CMM
  w.u32(0x02100000); // 8 version 2.1.0
  w.sig('mntr'); // 12 device class
  w.sig('RGB '); // 16 data colour space
  w.sig('XYZ '); // 20 PCS
  w.u16(safeDate.getFullYear()).u16(safeDate.getMonth() + 1).u16(safeDate.getDate()); // 24 date
  w.u16(safeDate.getHours()).u16(safeDate.getMinutes()).u16(safeDate.getSeconds()); // 30 time
  w.sig('acsp'); // 36 profile file signature
  w.sig('MSFT'); // 40 primary platform
  w.u32(0); // 44 profile flags
  w.u32(0); // 48 device manufacturer
  w.u32(0); // 52 device model
  w.zeros(8); // 56 device attributes
  w.u32(0); // 64 rendering intent: perceptual
  w.i32(s15f16(D50_XYZ[0])).i32(s15f16(D50_XYZ[1])).i32(s15f16(D50_XYZ[2])); // 68 PCS illuminant D50
  const creator = (opts.creator ?? 'VDSP').padEnd(4, ' ').slice(0, 4);
  w.sig(creator); // 80 profile creator
  w.zeros(16); // 84 profile ID (not computed)
  w.zeros(28); // 100 reserved
  if (w.length !== headerSize) throw new Error('ICC header size mismatch');

  // ---- tag table ----
  w.u32(tags.length);
  for (const tag of tags) {
    const offset = offsets.get(tag.data)!;
    w.sig(tag.sig).u32(offset).u32(tag.data.length);
  }
  if (w.length !== headerSize + tableSize) throw new Error('ICC tag table size mismatch');

  // ---- tag data ----
  for (const b of blocks) {
    if (w.length < b.offset) w.zeros(b.offset - w.length);
    w.bytes(b.data);
  }
  if (w.length !== total) throw new Error('ICC profile size mismatch');
  return w.done();
}

/** Default file name for the exported profile. */
export function profileBaseName(profile: Pick<LevelCProfile, 'displayName' | 'targetName'>): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'display';
  return `vincent-${slug(profile.displayName)}-${slug(profile.targetName)}-level-c`;
}

/** Honest one-line description written into the ICC `desc` tag. */
export function profileDescription(profile: LevelCProfile, date: Date): string {
  const d = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const basis = profile.perChannel ? 'Level C tone and channel balance' : 'Level C gray tone (channel curves unused)';
  return `Vincent Display - ${profile.displayName} - ${profile.targetName} - ${basis} - ${d}`.slice(0, 120);
}

/* ------------------------------------------------------------------ */
/* Combined calibration: tone + colour -> target output profile        */
/* ------------------------------------------------------------------ */

/**
 * One saved calibration: the measured tone diagnostic and the camera colour
 * estimate of the same display. Any output format (target) is built from this
 * record on demand, so one measurement can be exported as sRGB gamma 2.2,
 * DCI-P3 gamma 2.4 or another SDR target.
 */
export interface CalibrationRecord {
  schema: 'vincent.calibration/1';
  id: string;
  createdAt: string;
  displayId: string | null;
  displayName: string;
  targetId: string;
  anchorLabel: string;
  /** Measured tone diagnostic (Level C result). Live proof is stripped before storage. */
  tone: SessionResult;
  /** Camera colour estimate (white point and primaries), or null when not measured. */
  colour: ColourReport | null;
}

export interface CalibratedProfile extends LevelCProfile {
  /** Linear gain applied to each display channel (R, G, B) to reach the target white point. Max is 1. */
  whiteBalanceGains: [number, number, number];
  /** Export target (format) of this profile. */
  outputTargetId: string;
  outputTargetName: string;
  /** True when a colour measurement (white point) was used for white balance. */
  colourApplied: boolean;
  measuredWhite: XY | null;
  targetWhite: XY;
  targetCurveLabel: string;
}

export function targetCurveLabel(t: Pick<TargetSpec, 'curve' | 'gamma'>): string {
  switch (t.curve) {
    case 'srgb':
      return 'sRGB piecewise';
    case 'gamma':
      return `gamma ${t.gamma}`;
    case 'bt1886':
      return 'BT.1886 (gamma 2.4)';
    default:
      return t.curve;
  }
}

/**
 * Per-channel linear gains (R, G, B) that move the measured display white
 * point to the target white point. Computed from the measured primaries and
 * measured white: g = M_measured^-1 · XYZ(target white). Normalised so the
 * largest gain is 1 (channels are only attenuated, never boosted), clamped to
 * 0.4..1 so a noisy reading cannot crush a channel.
 */
export function whiteBalanceGains(
  measuredWhite: XY,
  measuredPrimaries: { red: XY; green: XY; blue: XY },
  targetWhite: XY,
): [number, number, number] {
  try {
    const m = rgbToXyzMatrix({ ...measuredPrimaries, white: measuredWhite });
    const g = matVec(matInv(m), xyToXYZ(targetWhite, 1));
    if (!g.every((v) => Number.isFinite(v) && v > 0)) return [1, 1, 1];
    const max = Math.max(g[0], g[1], g[2]);
    if (!(max > 0)) return [1, 1, 1];
    return [clamp(g[0] / max, 0.4, 1), clamp(g[1] / max, 0.4, 1), clamp(g[2] / max, 0.4, 1)];
  } catch {
    return [1, 1, 1];
  }
}

/**
 * Build a corrected profile for an output target (format) from a saved
 * calibration. The tone curves invert the measured tone response to the
 * target tone curve (sRGB, gamma 2.2, gamma 2.4, BT.1886 ...) and include the
 * measured white-point balance per channel. Colorants are the target
 * primaries/white (adapted to D50).
 */
export function buildCalibratedProfile(record: CalibrationRecord, targetId?: string): CalibratedProfile | null {
  const target = TARGETS.find((t) => t.id === (targetId ?? record.targetId));
  if (!target || target.hdr) return null;
  const colour = record.colour;
  let gains: [number, number, number] = [1, 1, 1];
  let measuredWhite: XY | null = null;
  if (colour && colour.primaries.length === 3) {
    measuredWhite = colour.white.xy;
    const p = colour.primaries;
    gains = whiteBalanceGains(colour.white.xy, { red: p[0].xy, green: p[1].xy, blue: p[2].xy }, target.white);
  }
  const base = buildProfileCore(record.tone, target, gains, target.id);
  if (!base) return null;
  return {
    ...base,
    whiteBalanceGains: gains,
    outputTargetId: target.id,
    outputTargetName: target.name,
    colourApplied: Boolean(measuredWhite),
    measuredWhite,
    targetWhite: target.white,
    targetCurveLabel: targetCurveLabel(target),
  };
}

/** Default file name for a calibrated profile export. */
export function calibratedBaseName(profile: Pick<CalibratedProfile, 'displayName' | 'outputTargetName'>): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'display';
  return `vincent-${slug(profile.displayName)}-${slug(profile.outputTargetName)}-calibrated`;
}

/** Honest one-line description written into the ICC `desc` tag. */
export function calibratedDescription(profile: CalibratedProfile, date: Date): string {
  const d = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const basis = profile.colourApplied ? 'tone + white balance' : 'tone only (no colour measurement)';
  return `Vincent Display - ${profile.displayName} - ${profile.outputTargetName} - ${basis} - ${d}`.slice(0, 120);
}

export interface CalibrationTargetChoice {
  id: string;
  name: string;
  curve: string;
  description: string;
}

/** SDR output formats a calibration can be exported to. */
export function calibrationTargetChoices(): CalibrationTargetChoice[] {
  return TARGETS.filter((t) => !t.hdr).map((t) => ({
    id: t.id,
    name: t.name,
    curve: targetCurveLabel(t),
    description: t.description,
  }));
}

/* ------------------------------------------------------------------ */
/* Recalibration: check an applied profile against the target          */
/* ------------------------------------------------------------------ */

export interface VerifyCheck {
  id: string;
  label: string;
  detail: string;
  value: string;
  limit: string;
  pass: boolean | null;
}

export interface VerificationReport {
  schema: 'vincent.verify/1';
  createdAt: string;
  targetId: string;
  targetName: string;
  measuredGamma: number;
  targetGamma: number;
  whiteXy: XY | null;
  targetWhiteXy: XY;
  whiteDistanceXy: number | null;
  whiteDeltaE: number | null;
  toneMaxDevPct: number;
  baseline: { createdAt: string; gamma: number; whiteXy: XY | null } | null;
  gammaChange: number | null;
  whiteDistanceChange: number | null;
  checks: VerifyCheck[];
  pass: boolean;
}

export const VERIFY_LIMITS = {
  maxGammaError: 0.12,
  maxToneDevPct: 5,
  maxWhiteDistanceXy: 0.012,
  maxWhiteDeltaE: 3,
} as const;

/**
 * Evaluate a verification session that was measured through the installed
 * display profile. The measured gamma, tone deviation and white point are
 * compared with the chosen target and, when given, with the calibration
 * baseline that produced the profile.
 */
export function buildVerificationReport(
  tone: SessionResult,
  colour: ColourReport | null,
  targetId: string,
  baseline: CalibrationRecord | null,
): VerificationReport | null {
  const target = TARGETS.find((t) => t.id === targetId && !t.hdr);
  const diag = tone.diagnostic;
  if (!target || !diag) return null;
  const measuredGamma = diag.measuredGamma;
  const targetGamma = target.curve === 'srgb' ? 2.2 : target.gamma;
  const whiteXy = colour ? colour.white.xy : null;
  const whiteDistanceXy = whiteXy ? Math.hypot(whiteXy.x - target.white.x, whiteXy.y - target.white.y) : null;
  const whiteDeltaE = whiteXy ? deltaE2000Xyz(xyToXYZ(whiteXy, 1), xyToXYZ(target.white, 1)) : null;
  const toneMaxDevPct = diag.maxDevPct;

  const baseDiag = baseline?.tone.diagnostic ?? null;
  const baseWhite = baseline?.colour?.white.xy ?? null;
  const base = baseDiag
    ? { createdAt: baseline!.createdAt, gamma: baseDiag.measuredGamma, whiteXy: baseWhite }
    : null;
  const gammaChange = baseDiag ? measuredGamma - baseDiag.measuredGamma : null;
  const baseDist = baseWhite ? Math.hypot(baseWhite.x - target.white.x, baseWhite.y - target.white.y) : null;
  const whiteDistanceChange = whiteDistanceXy != null && baseDist != null ? whiteDistanceXy - baseDist : null;

  const gammaPass = Math.abs(measuredGamma - targetGamma) <= VERIFY_LIMITS.maxGammaError;
  const tonePass = toneMaxDevPct <= VERIFY_LIMITS.maxToneDevPct;
  const whitePass = whiteDistanceXy != null ? whiteDistanceXy <= VERIFY_LIMITS.maxWhiteDistanceXy : null;
  const whiteDEPass = whiteDeltaE != null ? whiteDeltaE <= VERIFY_LIMITS.maxWhiteDeltaE : null;

  const checks: VerifyCheck[] = [
    {
      id: 'gamma',
      label: 'Measured gamma vs target',
      detail: 'Log-log fit of the measured gray response, compared with the target curve.',
      value: measuredGamma.toFixed(2),
      limit: `${targetGamma.toFixed(2)} ± ${VERIFY_LIMITS.maxGammaError}`,
      pass: gammaPass,
    },
    {
      id: 'tone',
      label: 'Tone deviation from target curve',
      detail: `Largest deviation of the measured gray response from the ${target.name} target curve.`,
      value: `${toneMaxDevPct.toFixed(1)}%`,
      limit: `≤ ${VERIFY_LIMITS.maxToneDevPct}% of white`,
      pass: tonePass,
    },
    {
      id: 'white-xy',
      label: 'White point vs target (xy distance)',
      detail: 'Distance between the measured white chromaticity and the target white point.',
      value: whiteDistanceXy != null ? whiteDistanceXy.toFixed(4) : '—',
      limit: `≤ ${VERIFY_LIMITS.maxWhiteDistanceXy}`,
      pass: whitePass,
    },
    {
      id: 'white-de',
      label: 'White point vs target (ΔE₀₀)',
      detail: 'Chromaticity ΔE₀₀ between the measured white and the target white point.',
      value: whiteDeltaE != null ? whiteDeltaE.toFixed(2) : '—',
      limit: `≤ ${VERIFY_LIMITS.maxWhiteDeltaE}`,
      pass: whiteDEPass,
    },
  ];
  const pass = checks.every((c) => c.pass !== false);

  return {
    schema: 'vincent.verify/1',
    createdAt: new Date().toISOString(),
    targetId: target.id,
    targetName: target.name,
    measuredGamma,
    targetGamma,
    whiteXy,
    targetWhiteXy: target.white,
    whiteDistanceXy,
    whiteDeltaE,
    toneMaxDevPct,
    baseline: base,
    gammaChange,
    whiteDistanceChange,
    checks,
    pass,
  };
}

/** Short XY label used by the calibration UI. */
export function xyText(xy: XY): string {
  return `${xy.x.toFixed(4)}, ${xy.y.toFixed(4)}`;
}
