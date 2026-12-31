/**
 * Calibration session engine (SDR).
 *
 * Level A / B (anchored): measure → model the display → solve a per-channel
 * tone LUT + white-point gains → apply → verify with independent patches → gates.
 * Level C (unanchored): diagnostic tone-curve analysis only. No ΔE, no nits,
 * no white point, no gamut, no installable profile.
 *
 * Every reading in this build comes from the virtual hardware in simulator.ts.
 */
import { BRAND } from './brand';
import {
  bt1886Eval,
  bt1886Params,
  gamutCoverage,
  rgbToXyzMatrix,
  srgbToLinear,
  XYZtoLab,
  XYZtoXy,
  xyToXYZ,
  deltaE2000,
  type XY,
} from './color';
import { clamp, clamp01, matInv, matMul, matVec, scaleMat, type Mat3, type Vec3 } from './math';
import { buildLut3D, countAxisReversals, type Lut3D } from './lut';
import {
  createAnchor,
  findDisplay,
  findPhone,
  VirtualDisplay,
  VirtualPhone,
  type AnchorProfile,
  type PhoneCapabilityReport,
  type SensorReading,
  type TrustLevel,
} from './simulator';
import type { LiveProof } from './live';
import {
  TARGETS,
  grayPatchSet,
  primaryPatchSet,
  rampPatchSet,
  targetPrimaries,
  verifyPatchSet,
  type Patch,
  type TargetSpec,
  type ToneCurveKind,
} from './targets';

export const SOFTWARE = {
  name: BRAND.name,
  version: '0.1.0',
  creator: BRAND.creator,
  team: BRAND.team,
  github: 'benkhodabandeh',
  repository: BRAND.repoUrl,
};

/** Full-drive additivity gate: full white must be 1 ± this percentage of R + G + B. */
export const ADDITIVITY_LIMIT_PCT = 2.0;
/** Level C warning threshold: first white against the last white, in % of the white span. */
export const MAX_WHITE_DRIFT_PCT = 3.0;

/**
 * Full-drive additivity: solve W = a_R·R + a_G·G + a_B·B for the three
 * black-subtracted full-drive vectors (camera or XYZ space). Returns null when
 * the primaries are too close to dependence, a solution is not positive, or
 * the rebuilt white does not reproduce the measured white.
 */
export function additivityFromFullDrives(
  R: Vec3,
  G: Vec3,
  B: Vec3,
  W: Vec3,
): { a: [number, number, number]; devPct: number } | null {
  const M: Mat3 = [R[0], G[0], B[0], R[1], G[1], B[1], R[2], G[2], B[2]];
  let inv: Mat3;
  try {
    inv = matInv(M);
  } catch {
    return null;
  }
  if (!inv.every((v) => Number.isFinite(v))) return null;
  const a = matVec(inv, W);
  if (!a.every((v) => Number.isFinite(v) && v > 0)) return null;
  const rebuilt: Vec3 = [
    a[0] * R[0] + a[1] * G[0] + a[2] * B[0],
    a[0] * R[1] + a[1] * G[1] + a[2] * B[1],
    a[0] * R[2] + a[1] * G[2] + a[2] * B[2],
  ];
  if (rebuilt.some((v, k) => Math.abs(v - W[k]) > 1e-9 * Math.max(W[k], 1e-12) + 1e-12)) return null;
  return {
    a: [a[0], a[1], a[2]],
    devPct: Math.max(...a.map((v) => Math.abs(v - 1) * 100)),
  };
}

/* ------------------------------------------------------------------ */
/* Public types                                                         */
/* ------------------------------------------------------------------ */

export const TRUST_NAMES: Record<TrustLevel, string> = {
  A: 'Level A · Reference-anchored',
  B: 'Level B · Spectrally modelled',
  C: 'Level C · Unanchored (diagnostic)',
};

export type StageId =
  | 'warmup'
  | 'preflight'
  | 'premeasure'
  | 'before'
  | 'solve'
  | 'apply'
  | 'verify'
  | 'gates'
  | 'diagnostic'
  | 'done'
  | 'failed';

export interface SessionProgress {
  type: 'stage' | 'tick' | 'done' | 'error';
  stage: StageId;
  label: string;
  done?: number;
  total?: number;
  patchLabel?: string;
  /** Signal shown on screen for the current patch (swatch preview). */
  signal?: [number, number, number];
  live?: { label: string; dE?: number; xyz?: Vec3; target?: Vec3 };
  message?: string;
}

export type SessionEmit = (e: SessionProgress) => void | Promise<void>;

export interface SessionOptions {
  displayId: string;
  phoneId: string;
  targetId: string;
  targetLuminance: number;
  level: TrustLevel;
  anchor: AnchorProfile | null;
  seed?: number;
  emit?: SessionEmit;
}

export interface Metrics {
  whitePointDE: number;
  grayAvg: number;
  grayMax: number;
  colorAvg: number;
  colorMax: number;
  overallAvg: number;
  overallMax: number;
  luminanceMeasured: number;
  luminanceTarget: number;
  luminanceDevPct: number;
}

export interface VerifyPoint {
  label: string;
  role: Patch['role'];
  signal: [number, number, number];
  targetXyz: Vec3;
  beforeXyz: Vec3 | null;
  afterXyz: Vec3 | null;
  dEBefore: number | null;
  dEAfter: number | null;
  nearFloor: boolean;
}

export interface GateResult {
  id: string;
  label: string;
  limit: string;
  value: string;
  passed: boolean | null;
  detail: string;
}

export interface TonePoint {
  signal: number;
  targetRel: number;
  beforeRel: number | null;
  afterRel: number | null;
}

export type ChannelKey = 'r' | 'g' | 'b';

/** Tone response of one display channel, measured from its own red / green / blue ramp. */
export interface ChannelTone {
  channel: ChannelKey;
  /** Camera channel (0 = R, 1 = G, 2 = B) that answered most strongly to this display channel. */
  cameraChannel: number;
  /** True only when the full-drive patch was strong, unclipped and above the noise floor and the fit is sane. */
  reliable: boolean;
  /** Signal → response relative to full drive (1 at the full-drive patch). Sorted by signal. */
  points: Array<{ signal: number; rel: number; targetRel: number; devPct: number }>;
  /** Log-log fit of the channel response over 10%..100% signal; 0 when it cannot be fitted. */
  gamma: number;
}

/**
 * Full-drive additivity check: x(white) = a_R x(R 100%) + a_G x(G 100%) + a_B x(B 100%).
 * Perfectly additive channels give a = [1, 1, 1]. `passed` is false when the
 * largest deviation exceeds `limitPct`; per-channel curves are not trusted then.
 */
export interface AdditivityResult {
  a: [number, number, number];
  devPct: number;
  limitPct: number;
  passed: boolean;
}

export interface DiagnosticResult {
  /** Gray ramp points. `rel` is measured black-subtracted luminance relative to native white. */
  points: Array<{ signal: number; rel: number; targetRel: number; devPct: number }>;
  measuredGamma: number;
  gammaTarget: string;
  maxDevPct: number;
  whiteRel: number;
  channelBalance: { rg: number; bg: number };
  /** Per-channel tone from the red, green and blue ramps (Level C live and simulated sessions). */
  channelTone?: ChannelTone[];
  /**
   * Full-drive channel additivity (Level C live and simulated sessions).
   * Absent or null means the check could not be computed, in which case
   * per-channel curves are not trusted for a profile.
   */
  additivity?: AdditivityResult | null;
  note: string;
}

export interface SessionResult {
  id: string;
  createdAt: string;
  software: typeof SOFTWARE;
  /** True for the built-in virtual hardware. False for a live phone session. */
  simulated: boolean;
  level: TrustLevel;
  levelName: string;
  display: {
    id: string;
    name: string;
    size: string;
    technology: string;
    connection: string;
    refreshHz: number;
    bitDepth: number;
    hdr: boolean;
    edid: string;
  };
  phone: { id: string; name: string; lens: string; sensor: string; osBuild: string; cameraId: string };
  anchor: {
    id: string;
    level: 'A' | 'B';
    instrument: string;
    createdAt: string;
    validation: { patches: number; avgDE: number; maxDE: number };
    uncertaintyDE: number;
    matrix: Mat3;
  } | null;
  target: {
    id: string;
    name: string;
    whiteName: string;
    curve: string;
    gamma: number;
    luminanceRequested: number;
    luminanceReached: number | null;
  };
  warmup: { repeatabilityDE: number; driftDE: number };
  /** Virtual hardware report. Null for a live phone session; see `live` instead. */
  preflight: PhoneCapabilityReport | null;
  native: {
    whiteXy: XY;
    whiteNits: number;
    blackNits: number | null;
    primaries: XY[] | null;
    peakNits: number | null;
  };
  coverage: number | null;
  coverageLabel: string;
  before: Metrics | null;
  after: Metrics | null;
  tone: TonePoint[] | null;
  /** Compact correction model. Build a .cube from it with buildCorrectionLut(). */
  correction: CorrectionExport | null;
  gains: Vec3 | null;
  /** Fitted channel responses of the measured display. */
  model: { gamma: Vec3; a: Vec3; residual: Vec3 } | null;
  luminanceLimited: boolean;
  whiteOutOfGamut: boolean;
  verify: VerifyPoint[] | null;
  gates: GateResult[];
  diagnostic: DiagnosticResult | null;
  warnings: string[];
  rejectedReadings: number;
  verdict: 'pass' | 'fail' | 'diagnostic';
  /** Present only for a live phone session over the USB link. */
  live?: LiveProof;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

function targetEotfRelative(target: TargetSpec, v: number): number {
  switch (target.curve) {
    case 'srgb':
      return srgbToLinear(v);
    case 'gamma':
      return Math.pow(clamp01(v), target.gamma);
    case 'bt1886':
      return bt1886Eval(bt1886Params(1, 0, 2.4), v);
    case 'pq':
    case 'hlg':
      throw new Error('HDR tone curves are not solved in this build.');
  }
}

function gammaTargetLabel(target: TargetSpec): string {
  if (target.curve === 'srgb') return 'sRGB piecewise (≈2.2)';
  if (target.curve === 'bt1886') return 'BT.1886 (γ 2.4)';
  return `gamma ${target.gamma}`;
}

function labOf(xyzNits: Vec3, refWhiteNits: Vec3): Vec3 {
  return XYZtoLab(
    [Math.max(xyzNits[0], 0), Math.max(xyzNits[1], 0), Math.max(xyzNits[2], 0)],
    refWhiteNits,
  );
}

function dE2000(a: Vec3, b: Vec3, refWhiteNits: Vec3): number {
  return deltaE2000(labOf(a, refWhiteNits), labOf(b, refWhiteNits));
}

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

function round(v: number, digits = 4): number {
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

function avgMax(xs: number[]): { avg: number; max: number } {
  if (!xs.length) return { avg: 0, max: 0 };
  return { avg: mean(xs), max: Math.max(...xs) };
}

/* ------------------------------------------------------------------ */
/* Display model and solver                                             */
/* ------------------------------------------------------------------ */

export interface ChannelResponse {
  /** Power-law fit y = a · v^gamma, valid when residual is small. */
  gamma: number;
  a: number;
  usePower: boolean;
  residual: number;
  /** Measured sample points (signal → linear fraction), monotone. */
  points: Array<{ v: number; y: number }>;
}

export interface DisplayModel {
  black: Vec3;
  /** Columns: XYZ of R, G, B at full signal, black subtracted (cd/m²). */
  N: Mat3;
  /** Per-channel response curves: signal → linear fraction (0..1). */
  curves: [ChannelResponse, ChannelResponse, ChannelResponse];
}

/**
 * Fit y = a·v^gamma in the log domain using samples with good signal-to-noise
 * (v ≥ 0.25), then test the fit against every sample above the dark floor.
 */
export function fitChannelResponse(input: Array<{ v: number; y: number }>): ChannelResponse {
  // Normalize: sort by signal and enforce a non-decreasing response.
  const points = input.map((p) => ({ v: p.v, y: p.y })).sort((a, b) => a.v - b.v);
  let maxY = 0;
  for (const p of points) {
    p.y = Math.min(1, Math.max(p.y, maxY));
    maxY = p.y;
  }
  const usable = points.filter((p) => p.v >= 0.25 && p.y > 1e-4);
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const p of usable) {
    const x = Math.log(p.v);
    const y = Math.log(p.y);
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const n = Math.max(usable.length, 1);
  const denom = n * sxx - sx * sx;
  let gamma = 2.2;
  let a = 1;
  if (Math.abs(denom) > 1e-12) {
    gamma = (n * sxy - sx * sy) / denom;
    a = Math.exp((sy - gamma * sx) / n);
  }
  if (!(gamma > 0.3 && gamma < 6) || !(a > 0.2 && a < 1.03)) {
    return { gamma: 2.2, a: 1, usePower: false, residual: Infinity, points };
  }
  let residual = 0;
  for (const p of points) {
    if (p.v < 0.125 || p.y < 1e-3) continue;
    const pred = a * Math.pow(p.v, gamma);
    residual = Math.max(residual, Math.abs(pred - p.y) / p.y);
  }
  return { gamma, a, usePower: residual < 0.04, residual, points };
}

export function buildDisplayModel(
  black: Vec3,
  primaries: [Vec3, Vec3, Vec3],
  ramps: Array<{ patch: Patch; xyz: Vec3 }>,
): DisplayModel {
  const [R, G, B] = primaries;
  const N: Mat3 = [
    R[0] - black[0], G[0] - black[0], B[0] - black[0],
    R[1] - black[1], G[1] - black[1], B[1] - black[1],
    R[2] - black[2], G[2] - black[2], B[2] - black[2],
  ];
  const invN = matInv(N);
  const curves: DisplayModel['curves'] = [
    fitChannelResponse([{ v: 0, y: 0 }, { v: 1, y: 1 }]),
    fitChannelResponse([{ v: 0, y: 0 }, { v: 1, y: 1 }]),
    fitChannelResponse([{ v: 0, y: 0 }, { v: 1, y: 1 }]),
  ];
  const chIndex: Record<string, number> = { r: 0, g: 1, b: 2 };
  for (const key of ['r', 'g', 'b'] as const) {
    const ci = chIndex[key];
    const pts: Array<{ v: number; y: number }> = [{ v: 0, y: 0 }];
    for (const sample of ramps) {
      const v = sample.patch[key];
      if (v <= 0 || v >= 1) continue;
      const delta: Vec3 = [
        sample.xyz[0] - black[0],
        sample.xyz[1] - black[1],
        sample.xyz[2] - black[2],
      ];
      const lin = matVec(invN, delta);
      pts.push({ v, y: clamp(lin[ci], 0, 1.05) });
    }
    pts.push({ v: 1, y: 1 });
    pts.sort((a, b) => a.v - b.v);
    // Enforce a non-decreasing response.
    let maxY = 0;
    for (const p of pts) {
      p.y = Math.min(1, Math.max(p.y, maxY));
      maxY = p.y;
    }
    pts[pts.length - 1].y = 1;
    curves[ci] = fitChannelResponse(pts);
  }
  return { black, N, curves };
}

/** Invert a channel response: linear fraction y → signal v. */
export function invertResponse(resp: ChannelResponse, y: number): number {
  const target = clamp01(y);
  if (target <= 0) return 0;
  if (resp.usePower) {
    return clamp01(Math.pow(target / resp.a, 1 / resp.gamma));
  }
  const points = resp.points;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (target <= b.y) {
      if (b.y - a.y < 1e-12) return a.v;
      return a.v + ((target - a.y) / (b.y - a.y)) * (b.v - a.v);
    }
  }
  return 1;
}

/** Compact, reproducible description of the solved correction. */
export interface CorrectionExport {
  /** Target linear RGB → display linear (native channel units). */
  matrix: Mat3;
  offset: Vec3;
  curves: ChannelResponse[];
  targetCurve: ToneCurveKind;
  targetGamma: number;
  /** Luminance weights of the target primaries. */
  targetYRow: Vec3;
  luminanceReached: number;
}

interface SolvedCalibration {
  lut: Lut3D;
  correction: CorrectionExport;
  gains: Vec3;
  luminanceReached: number;
  luminanceLimited: boolean;
  whiteOutOfGamut: boolean;
  reversals: number;
  clippedNodes: number;
}

/** Size of the LUT that is applied to the display during the session. */
export const APPLY_LUT_SIZE = 33;

/** Channel values this far below zero are black level, not out of gamut. */
const NEG_CHANNEL_TOL = 0.004;

function eotfOf(curve: ToneCurveKind, gamma: number, v: number): number {
  switch (curve) {
    case 'srgb':
      return srgbToLinear(v);
    case 'gamma':
      return Math.pow(clamp01(v), gamma);
    case 'bt1886':
      return bt1886Eval(bt1886Params(1, 0, 2.4), v);
    case 'pq':
    case 'hlg':
      throw new Error('HDR tone curves are not solved in this build.');
  }
}

/** Build a 3D LUT (size³) from a correction: target signal → display signal. */
export function buildCorrectionLut(correction: CorrectionExport, size: number): Lut3D {
  const { matrix, offset, curves, targetYRow } = correction;
  return buildLut3D(size, (r, g, b) => {
    const l: Vec3 = [
      eotfOf(correction.targetCurve, correction.targetGamma, r),
      eotfOf(correction.targetCurve, correction.targetGamma, g),
      eotfOf(correction.targetCurve, correction.targetGamma, b),
    ];
    return mapTargetLinear(l, matrix, offset, curves, targetYRow);
  });
}

/** Gamut-map a target-linear color into the display range, then invert the channel curves. */
function mapTargetLinear(
  l: Vec3,
  matrix: Mat3,
  offset: Vec3,
  curves: ChannelResponse[],
  targetYRow: Vec3,
): Vec3 {
  const apply = (v: Vec3): Vec3 => {
    const m = matVec(matrix, v);
    return [m[0] + offset[0], m[1] + offset[1], m[2] + offset[2]];
  };
  const inRange = (y: Vec3) =>
    y[0] >= -NEG_CHANNEL_TOL && y[0] <= 1 + 1e-7 &&
    y[1] >= -NEG_CHANNEL_TOL && y[1] <= 1 + 1e-7 &&
    y[2] >= -NEG_CHANNEL_TOL && y[2] <= 1 + 1e-7;
  let y = apply(l);
  if (!inRange(y)) {
    // Keep luminance and reduce chroma toward the neutral axis of the target.
    const n = clamp01(targetYRow[0] * l[0] + targetYRow[1] * l[1] + targetYRow[2] * l[2]);
    let lo = 0;
    let hi = 1;
    for (let it = 0; it < 14; it++) {
      const mid = (lo + hi) / 2;
      const lm: Vec3 = [
        (1 - mid) * l[0] + mid * n,
        (1 - mid) * l[1] + mid * n,
        (1 - mid) * l[2] + mid * n,
      ];
      if (inRange(apply(lm))) hi = mid;
      else lo = mid;
    }
    const lm: Vec3 = [(1 - hi) * l[0] + hi * n, (1 - hi) * l[1] + hi * n, (1 - hi) * l[2] + hi * n];
    y = apply(lm);
  }
  return [
    invertResponse(curves[0], clamp01(y[0])),
    invertResponse(curves[1], clamp01(y[1])),
    invertResponse(curves[2], clamp01(y[2])),
  ];
}

function solveCalibration(
  model: DisplayModel,
  target: TargetSpec,
  requestedLuminance: number,
): SolvedCalibration {
  const Yw = requestedLuminance;
  const M_target = rgbToXyzMatrix(targetPrimaries(target));
  const invN = matInv(model.N);
  // y = A·l + b maps target linear RGB l to native display channel units.
  const A = scaleMat(matMul(invN, M_target), Yw);
  const b: Vec3 = matVec(invN, [-model.black[0], -model.black[1], -model.black[2]]);

  const yWhite: Vec3 = [
    A[0] + A[1] + A[2] + b[0],
    A[3] + A[4] + A[5] + b[1],
    A[6] + A[7] + A[8] + b[2],
  ];
  const whiteOutOfGamut = yWhite.some((c) => c < 0);
  const maxG = Math.max(yWhite[0], yWhite[1], yWhite[2]);
  let luminanceLimited = false;
  let luminanceReached = Yw;
  let matrix = A;
  let offset = b;
  if (maxG > 1) {
    luminanceLimited = true;
    luminanceReached = Yw / maxG;
    matrix = scaleMat(A, 1 / maxG);
    offset = [b[0] / maxG, b[1] / maxG, b[2] / maxG];
  }
  const gains: Vec3 = [
    Math.max(0, matrix[0] + matrix[1] + matrix[2] + offset[0]),
    Math.max(0, matrix[3] + matrix[4] + matrix[5] + offset[1]),
    Math.max(0, matrix[6] + matrix[7] + matrix[8] + offset[2]),
  ];
  const targetYRow: Vec3 = [M_target[3], M_target[4], M_target[5]];
  const correction: CorrectionExport = {
    matrix,
    offset,
    curves: model.curves,
    targetCurve: target.curve,
    targetGamma: target.gamma,
    targetYRow,
    luminanceReached,
  };
  const lut = buildCorrectionLut(correction, APPLY_LUT_SIZE);
  const reversals = countAxisReversals(lut);

  // Count target colors the panel cannot reproduce (11³ probe grid).
  let clippedNodes = 0;
  for (let bi = 0; bi < 11; bi++) {
    for (let gi = 0; gi < 11; gi++) {
      for (let ri = 0; ri < 11; ri++) {
        const l: Vec3 = [
          eotfOf(target.curve, target.gamma, ri / 10),
          eotfOf(target.curve, target.gamma, gi / 10),
          eotfOf(target.curve, target.gamma, bi / 10),
        ];
        const y = matVec(matrix, l);
        const out = [0, 1, 2].some((c) => y[c] + offset[c] > 1 + 1e-9 || y[c] + offset[c] < -NEG_CHANNEL_TOL);
        if (out) clippedNodes++;
      }
    }
  }

  return {
    lut,
    correction,
    gains,
    luminanceReached,
    luminanceLimited,
    whiteOutOfGamut,
    reversals,
    clippedNodes,
  };
}

/* ------------------------------------------------------------------ */
/* Gates                                                                */
/* ------------------------------------------------------------------ */

function buildGates(
  level: 'A' | 'B',
  anchor: AnchorProfile,
  warmup: { repeatabilityDE: number; driftDE: number },
  after: Metrics,
  hdr: boolean,
): GateResult[] {
  const g: GateResult[] = [];
  const chk = (id: string, label: string, limit: string, value: number, pass: boolean, fmt = (v: number) => v.toFixed(2)): GateResult => ({
    id,
    label,
    limit,
    value: fmt(value),
    passed: pass,
    detail: pass ? 'Within limit' : 'Above limit',
  });

  g.push(chk('repeat', 'White repeatability (10 reads)', '≤ 0.30 ΔE2000', warmup.repeatabilityDE, warmup.repeatabilityDE <= 0.3));
  g.push(chk('drift', 'Drift during session', '≤ 0.50 ΔE2000', warmup.driftDE, warmup.driftDE <= 0.5));

  if (level === 'A') {
    const ok = anchor.validation.avgDE <= 1.0 && anchor.validation.maxDE <= 2.0;
    g.push({
      id: 'anchor',
      label: 'Anchor matrix on unseen patches',
      limit: 'avg ≤ 1.00 · max ≤ 2.00 ΔE2000',
      value: `${anchor.validation.avgDE.toFixed(2)} / ${anchor.validation.maxDE.toFixed(2)}`,
      passed: ok,
      detail: ok ? `Validated on ${anchor.validation.patches} patches` : 'Re-run the reference anchor session',
    });
  } else {
    g.push({
      id: 'anchor',
      label: 'Anchor matrix on unseen patches',
      limit: 'avg ≤ 1.00 · max ≤ 2.00 ΔE2000',
      value: `${anchor.validation.avgDE.toFixed(2)} / ${anchor.validation.maxDE.toFixed(2)}`,
      passed: null,
      detail: `Spectral model. Stated uncertainty ±${anchor.uncertaintyDE.toFixed(1)} ΔE. Not certified.`,
    });
  }

  g.push(chk('white', 'White point', '≤ 1.00 ΔE2000', after.whitePointDE, after.whitePointDE <= 1.0));
  g.push(chk('grayAvg', 'Grayscale average', '≤ 1.00 ΔE2000', after.grayAvg, after.grayAvg <= 1.0));
  g.push(chk('grayMax', 'Grayscale maximum', '≤ 2.00 ΔE2000', after.grayMax, after.grayMax <= 2.0));
  g.push(chk('colorAvg', 'Color set average', '≤ 1.50 ΔE2000', after.colorAvg, after.colorAvg <= 1.5));
  g.push(chk('colorMax', 'Color set maximum', '≤ 3.00 ΔE2000', after.colorMax, after.colorMax <= 3.0));
  g.push(
    chk(
      'lum',
      'White luminance',
      'within ±5%',
      after.luminanceDevPct,
      Math.abs(after.luminanceDevPct) <= 5,
      (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`,
    ),
  );
  if (hdr) {
    g.push({
      id: 'hdr',
      label: 'HDR panel capability',
      limit: 'ΔE ITP avg ≤ 3 · max ≤ 6',
      value: 'Not evaluated',
      passed: null,
      detail: 'HDR solve is planned for v0.2',
    });
  }
  return g;
}

/* ------------------------------------------------------------------ */
/* Session                                                              */
/* ------------------------------------------------------------------ */

const FRAMES = { single: 24, white: 32, dark: 40 };

export async function runSession(opts: SessionOptions): Promise<SessionResult> {
  const emit: SessionEmit = opts.emit ?? (() => {});
  const displayPreset = findDisplay(opts.displayId);
  const phonePreset = findPhone(opts.phoneId);
  const target = TARGETS.find((t) => t.id === opts.targetId);
  if (!displayPreset) throw new Error('Display not found. Pick a display and start the session again.');
  if (!phonePreset) throw new Error('Phone not found. Pick a measurement phone and start again.');
  if (!target) throw new Error('Target not found. Pick a target and start again.');
  if (target.hdr) {
    throw new Error(
      `${target.name} needs the HDR path, which is planned for v0.2. Run an SDR target now, or pick HDR10/HLG when the HDR phase ships.`,
    );
  }
  const level = opts.level;
  const anchor = opts.anchor;
  if (level !== 'C') {
    if (!anchor) {
      throw new Error(
        `Level ${level} needs an anchor for ${displayPreset.name} and ${phonePreset.name}. Create the anchor first, or run Level C to get a diagnostic tone check.`,
      );
    }
    if (anchor.phoneId !== phonePreset.id || anchor.displayId !== displayPreset.id) {
      throw new Error(
        'The anchor does not match this phone and display. Use the anchor for this exact pair, or create a new one.',
      );
    }
    if (anchor.level !== level) {
      throw new Error(
        `The selected anchor is Level ${anchor.level}, but the session is Level ${level}. Pick the matching anchor or level.`,
      );
    }
  }

  const seed = opts.seed ?? 0x56494e43;
  const display = new VirtualDisplay(displayPreset);
  const phone = new VirtualPhone(phonePreset, seed);
  const warnings: string[] = [];
  let rejected = 0;

  const read = (patch: { r: number; g: number; b: number }, frames: number): SensorReading => {
    // Dark patches use a longer exposure (more frames) so shadow noise stays low.
    const dark = Math.max(patch.r, patch.g, patch.b) <= 0.22;
    const n = dark ? frames * 4 : frames;
    const r = phone.read(display, display.truth(patch), { frames: n, level, anchor });
    if (r.flags.includes('clipped') || r.flags.includes('noisy')) rejected++;
    return r;
  };
  const xyzOf = (r: SensorReading): Vec3 => r.xyz ?? [0, 0, 0];

  const stage = async (id: StageId, label: string) => {
    await emit({ type: 'stage', stage: id, label });
  };
  const tick = async (
    id: StageId,
    done: number,
    total: number,
    patchLabel?: string,
    live?: SessionProgress['live'],
    signal?: [number, number, number],
  ) => {
    await emit({ type: 'tick', stage: id, label: patchLabel ?? '', done, total, patchLabel, signal, live });
  };
  const pause = async (ms: number) => {
    await new Promise((res) => setTimeout(res, ms));
  };

  /* ---------------- Stage 1: warm-up and repeatability ---------------- */
  await stage('warmup', 'Warm-up and white repeatability');
  const whiteReads: Vec3[] = [];
  const nativeWhiteSignal = { r: 1, g: 1, b: 1 };
  for (let i = 0; i < 10; i++) {
    const r = read(nativeWhiteSignal, FRAMES.white);
    if (r.xyz) whiteReads.push(r.xyz);
    await tick('warmup', i + 1, 10, 'White', r.xyz ? { label: 'White', xyz: r.xyz } : undefined, [1, 1, 1]);
  }
  const warmupRepeatability = (() => {
    if (level === 'C' || !whiteReads.length) return 0;
    const ref = whiteReads[0];
    return Math.max(...whiteReads.map((x) => dE2000(x, ref, ref)));
  })();
  let repeatabilityDE = warmupRepeatability;
  let driftDE = 0;

  /* ---------------- Stage 2: phone preflight ---------------- */
  await stage('preflight', 'Phone preflight: dark frames, flicker, linearity, placement');
  const capability = phone.capability(displayPreset);
  const dark = read({ r: 0, g: 0, b: 0 }, FRAMES.dark);
  await pause(0);
  await tick('preflight', 1, 1, 'Dark frames', {
    label: 'Sensor floor',
    xyz: dark.xyz ?? undefined,
  });
  if (capability.flicker.detected) {
    warnings.push(
      `PWM ripple ${capability.flicker.ripplePct.toFixed(2)}% at ~${capability.flicker.hz} Hz. Exposures use whole flicker periods.`,
    );
  }
  if (capability.linearityErrorPct > 0.5) {
    warnings.push(`Phone linearity error ${capability.linearityErrorPct.toFixed(2)}% exceeds 0.5%. Reading uncertainty is higher.`);
  }

  /* ---------------- Stage 3: pre-measure ---------------- */
  await stage('premeasure', 'Pre-measure: primaries, white, black, ramps and grays');
  const graySet = grayPatchSet(21);
  const rampSet = rampPatchSet(17);
  const primSet = primaryPatchSet();
  const whitePatch = graySet[0];
  const blackPatch = graySet[graySet.length - 1];
  const pre: {
    primaries: Vec3[];
    ramps: Array<{ patch: Patch; xyz: Vec3; cam: Vec3; flags: string[] }>;
    grays: Array<{ patch: Patch; xyz: Vec3; cam: Vec3; flags: string[] }>;
  } = {
    primaries: [],
    ramps: [],
    grays: [],
  };
  const preTotal = primSet.length + rampSet.length + graySet.length;
  let done = 0;

  for (const p of primSet) {
    const r = read(p, FRAMES.single);
    pre.primaries.push(xyzOf(r));
    await tick('premeasure', ++done, preTotal, p.label, r.xyz ? { label: p.label, xyz: r.xyz } : undefined, [p.r, p.g, p.b]);
  }
  // White reference for the ramps.
  const preWhite = read(whitePatch, FRAMES.white);
  for (const p of rampSet) {
    const r = read(p, FRAMES.single);
    pre.ramps.push({ patch: p, xyz: xyzOf(r), cam: r.cameraRgb, flags: r.flags });
    await tick('premeasure', ++done, preTotal, p.label, r.xyz ? { label: p.label, xyz: r.xyz } : undefined, [p.r, p.g, p.b]);
  }
  const preBlack = read(blackPatch, FRAMES.dark);
  for (const p of graySet.slice(1, -1)) {
    const r = read(p, FRAMES.single);
    pre.grays.push({ patch: p, xyz: xyzOf(r), cam: r.cameraRgb, flags: r.flags });
    await tick('premeasure', ++done, preTotal, p.label, r.xyz ? { label: p.label, xyz: r.xyz } : undefined, [p.r, p.g, p.b]);
  }

  const nativeWhite = xyzOf(preWhite);
  const nativeBlack = xyzOf(preBlack);
  const nativeWhiteXy = XYZtoXy(nativeWhite);

  /* ---------------- Level C: diagnostic path ---------------- */
  if (level === 'C') {
    await stage('diagnostic', 'Diagnostic: tone curve relative to native white');
    const camLum = (c: Vec3) => 0.25 * c[0] + 0.6 * c[1] + 0.15 * c[2];
    const whiteCam = preWhite.cameraRgb;
    const blackCam = preBlack.cameraRgb;
    const whiteLum = camLum(whiteCam);
    // The display black floor + camera offset is removed before comparing
    // against the white span, exactly like the live path. Without this the low
    // end of the curve is lifted and the fitted gamma is pulled low.
    const blackLum = Math.max(0, Math.min(camLum(blackCam), 0.5 * Math.max(whiteLum, 1e-12)));
    const whiteSpan = Math.max(whiteLum - blackLum, 1e-12);

    // Gray points: white, the pre-measured grays, black — sorted by signal.
    const grayReadings = [
      { signal: 1, label: 'White', cam: whiteCam },
      ...pre.grays.map((g) => ({ signal: g.patch.r, label: g.patch.label, cam: g.cam })),
      { signal: 0, label: 'Black', cam: blackCam },
    ].sort((a, b) => a.signal - b.signal);
    const diagPoints: DiagnosticResult['points'] = [];
    let num = 0;
    let den = 0;
    for (let i = 0; i < grayReadings.length; i++) {
      const g = grayReadings[i];
      const rel = clamp((camLum(g.cam) - blackLum) / whiteSpan, 0, 1.25);
      const targetRel = targetEotfRelative(target, g.signal);
      diagPoints.push({ signal: g.signal, rel, targetRel, devPct: (rel - targetRel) * 100 });
      if (g.signal >= 0.1 && g.signal < 1 && rel > 1e-6) {
        const lv = Math.log(g.signal);
        num += lv * Math.log(rel);
        den += lv * lv;
      }
      await tick('diagnostic', i + 1, grayReadings.length, g.label, undefined, [g.signal, g.signal, g.signal]);
    }
    const measuredGamma = den > 0 ? num / den : 0;

    // Per-channel tone from the red, green and blue ramps. For each display
    // channel the camera channel with the strongest answer at full drive is
    // used; the response is normalised by full drive with black subtracted.
    const channelTone: ChannelTone[] = (['r', 'g', 'b'] as ChannelKey[]).map((key) => {
      const patches = pre.ramps
        .filter((r) => r.patch.role === 'ramp' && r.patch[key] > 0)
        .sort((a, b) => a.patch[key] - b.patch[key]);
      const full = patches[patches.length - 1];
      const points: ChannelTone['points'] = [];
      if (!full || Math.abs(full.patch[key] - 1) > 1e-9) {
        return { channel: key, cameraChannel: -1, reliable: false, points, gamma: 0 };
      }
      let cam = 0;
      for (let k = 1; k < 3; k++) if (full.cam[k] > full.cam[cam]) cam = k;
      const fullRate = full.cam[cam];
      const blackRate = clamp(blackCam[cam], 0, 0.5 * Math.max(fullRate, 1e-12));
      const span = Math.max(fullRate - blackRate, 1e-12);
      let cnum = 0;
      let cden = 0;
      let aboveFloor = 0;
      for (const p of patches) {
        const v = p.patch[key];
        const rel = clamp((p.cam[cam] - blackRate) / span, 0, 1.25);
        const targetRel = targetEotfRelative(target, v);
        points.push({ signal: v, rel, targetRel, devPct: (rel - targetRel) * 100 });
        if (v < 1 && rel > 0.004) aboveFloor++;
        if (v >= 0.1 && v < 1 && rel > 1e-6) {
          const lv = Math.log(v);
          cnum += lv * Math.log(rel);
          cden += lv * lv;
        }
      }
      const gamma = cden > 0 ? cnum / cden : 0;
      const strong =
        !full.flags.includes('near-floor') &&
        !full.flags.includes('clipped') &&
        full.cam[cam] >= 0.01 &&
        full.cam[cam] <= 0.9;
      const reliable = strong && points.length >= 4 && aboveFloor >= 3 && gamma > 0.5 && gamma < 4.5;
      return { channel: key, cameraChannel: cam, reliable, points, gamma };
    });

    const fullFor = (ch: ChannelKey) =>
      pre.ramps.find((r) => r.patch.role === 'ramp' && Math.abs(r.patch[ch] - 1) < 1e-9);
    const halfFor = (ch: ChannelKey) =>
      pre.ramps.find((r) => r.patch.role === 'ramp' && Math.abs(r.patch[ch] - 0.5) < 1e-9);
    const camFor = (ch: ChannelKey): number => {
      const t = channelTone.find((x) => x.channel === ch);
      return t && t.cameraChannel >= 0 ? t.cameraChannel : { r: 0, g: 1, b: 2 }[ch];
    };
    // Channel balance at 50 % drive relative to each channel's own full drive.
    // Both readings come from the same primary, so linear camera crosstalk cancels.
    const halfRatio = (ch: ChannelKey): number => {
      const f = fullFor(ch);
      const half = halfFor(ch);
      if (!f || !half) return 1;
      const cam = camFor(ch);
      const b = clamp(blackCam[cam], 0, 0.5 * Math.max(f.cam[cam], 1e-12));
      return (half.cam[cam] - b) / Math.max(f.cam[cam] - b, 1e-12);
    };
    const channelBalance = {
      rg: halfRatio('r') / Math.max(halfRatio('g'), 1e-12),
      bg: halfRatio('b') / Math.max(halfRatio('g'), 1e-12),
    };

    // Full-drive additivity: x(white) ?= x(R 100%) + x(G 100%) + x(B 100%).
    const additivity = (() => {
      const fr = fullFor('r');
      const fg = fullFor('g');
      const fb = fullFor('b');
      if (!fr || !fg || !fb) return null;
      const bRate = [0, 1, 2].map((c) => clamp(blackCam[c], 0, 0.5 * Math.max(whiteCam[c], 1e-12)));
      const full = (r: NonNullable<ReturnType<typeof fullFor>>): Vec3 =>
        [0, 1, 2].map((c) => Math.max(r.cam[c] - bRate[c], 0)) as Vec3;
      const Wv = [0, 1, 2].map((c) => Math.max(whiteCam[c] - bRate[c], 0)) as Vec3;
      return additivityFromFullDrives(full(fr), full(fg), full(fb), Wv);
    })();
    const additivityResult: DiagnosticResult['additivity'] = additivity
      ? {
          a: additivity.a,
          devPct: additivity.devPct,
          limitPct: ADDITIVITY_LIMIT_PCT,
          passed: additivity.devPct <= ADDITIVITY_LIMIT_PCT,
        }
      : null;

    // Drift compares the two whites on the black-subtracted span.
    const driftWhite = read(whitePatch, FRAMES.white);
    const driftPct = (Math.abs(camLum(driftWhite.cameraRgb) - whiteLum) / whiteSpan) * 100;
    const maxDevPct = Math.max(0, ...diagPoints.filter((p) => p.signal >= 0.05).map((p) => Math.abs(p.devPct)));

    const diagWarnings: string[] = [
      'Level C is a diagnostic mode. It measures the black-subtracted gray tone curve relative to the display native white, and the tone response of the red, green and blue channels from their own ramps. Per-channel curves are used for a profile only when full-drive additivity passes; otherwise all channels use the gray curve. It makes no ΔE, cd/m², white point or gamut claims.',
      'Readings come from the simulated virtual display and phone, not from real hardware. Do not treat this report as a measurement of your display.',
    ];
    const weakChannels = channelTone
      .filter((t) => !t.reliable)
      .map((t) => ({ r: 'red', g: 'green', b: 'blue' })[t.channel]);
    if (weakChannels.length > 0) {
      diagWarnings.push(
        `The ${weakChannels.join(', ')} channel did not give a strong enough response to measure its tone curve. Those channels are not corrected by a channel-specific curve. In the simulation, lower the phone noise or darken the room and run again.`,
      );
    }
    if (additivity && additivity.devPct > ADDITIVITY_LIMIT_PCT) {
      diagWarnings.push(
        `Additivity check failed: full white gives ${additivity.a
          .map((v) => `${(v * 100).toFixed(1)}%`)
          .join(' / ')} of the full red + green + blue sum (largest error ${additivity.devPct.toFixed(1)}%). The display channels do not add at full drive, so the per-channel ramps are not decomposed into channel gain and balance. Per-channel curves are not used: the profile corrects all three channels with the gray curve. Let the display warm up and run again; treat the curve shapes as provisional.`,
      );
    } else if (!additivity) {
      diagWarnings.push(
        'Additivity of the full red, green and blue drives could not be checked (the primary responses were too close to dependence or the rebuild check failed). Per-channel curves are not used: the profile corrects all three channels with the gray curve.',
      );
    }
    if (driftPct > MAX_WHITE_DRIFT_PCT) {
      diagWarnings.push(
        `White drifted ${driftPct.toFixed(1)}% during the session (first white against the last white). Let the display warm up longer and run again.`,
      );
    }

    const result: SessionResult = {
      id: `vd-${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
      software: SOFTWARE,
      simulated: true,
      level: 'C',
      levelName: TRUST_NAMES.C,
      display: {
        id: displayPreset.id,
        name: displayPreset.name,
        size: displayPreset.size,
        technology: displayPreset.technology,
        connection: displayPreset.connection,
        refreshHz: displayPreset.refreshHz,
        bitDepth: displayPreset.bitDepth,
        hdr: displayPreset.hdr,
        edid: displayPreset.edid,
      },
      phone: {
        id: phonePreset.id,
        name: phonePreset.name,
        lens: phonePreset.lens,
        sensor: phonePreset.sensor,
        osBuild: phonePreset.osBuild,
        cameraId: phonePreset.cameraId,
      },
      anchor: null,
      target: {
        id: target.id,
        name: target.name,
        whiteName: target.whiteName,
        curve: target.curve,
        gamma: target.gamma,
        luminanceRequested: opts.targetLuminance,
        luminanceReached: null,
      },
      warmup: { repeatabilityDE: 0, driftDE: 0 },
      preflight: capability,
      native: {
        // No white point is claimed at Level C: there is no anchor, and the
        // camera RGB values carry no calibrated colour meaning.
        whiteXy: { x: 0, y: 0 },
        whiteNits: 0,
        blackNits: null,
        primaries: null,
        peakNits: null,
      },
      coverage: null,
      coverageLabel: 'Not measured at Level C',
      before: null,
      after: null,
      tone: null,
      correction: null,
      gains: null,
      model: null,
      luminanceLimited: false,
      whiteOutOfGamut: false,
      verify: null,
      gates: [
        {
          id: 'level-c',
          label: 'Anchored accuracy claims',
          limit: 'Needs Level A or B',
          value: 'Not evaluated',
          passed: null,
          detail: 'Level C is diagnostic. No ΔE, no cd/m², no white point, no gamut claims.',
        },
      ],
      diagnostic: {
        points: diagPoints,
        measuredGamma,
        gammaTarget: gammaTargetLabel(target),
        maxDevPct,
        whiteRel: 1,
        channelBalance,
        channelTone,
        additivity: additivityResult,
        note: 'Black-subtracted gray tone curve relative to the display native white. Per-channel tone comes from the red, green and blue ramps (0% to 100% drive) and is used for a profile only when full-drive additivity passes; otherwise every channel uses the gray curve. Channel ratios at 50% compare each channel with its own full drive, so linear camera crosstalk cancels. Channel tone still includes the camera spectral response: the phone has no colour calibration. White point, primaries and absolute colour are not measured.',
      },
      warnings: [...diagWarnings, ...warnings],
      rejectedReadings: rejected,
      verdict: 'diagnostic',
    };
    await emit({ type: 'done', stage: 'done', label: 'Diagnostic complete' });
    return result;
  }

  /* ---------------- Level A / B ---------------- */
  const primariesXy: XY[] = pre.primaries.slice(0, 3).map((xyz) => XYZtoXy(xyz));
  const targetTri = [target.primaries.red, target.primaries.green, target.primaries.blue];
  const coverage = gamutCoverage(primariesXy, targetTri);
  const coverageLabel =
    coverage >= 0.995
      ? 'Full coverage'
      : `Limited · ${(coverage * 100).toFixed(1)}% of ${target.name}`;

  /* ---------------- Stage 4: before-state verification ---------------- */
  await stage('before', 'Measure before-state on the verification set');
  const verifySet = [...grayPatchSet(11), ...verifyPatchSet(36)];
  // Give every patch a unique id and label.
  verifySet.forEach((p, i) => {
    p.id = i;
    if (p.role === 'white' && i !== 0) p.label = 'White';
  });
  const YwRequested = opts.targetLuminance;
  const targetXyzAt = (signal: { r: number; g: number; b: number }, Yw: number): Vec3 => {
    const M = rgbToXyzMatrix(targetPrimaries(target));
    const lin: Vec3 = [
      targetEotfRelative(target, signal.r),
      targetEotfRelative(target, signal.g),
      targetEotfRelative(target, signal.b),
    ];
    const xyz = matVec(M, lin);
    return [xyz[0] * Yw, xyz[1] * Yw, xyz[2] * Yw];
  };

  const verifyPoints: VerifyPoint[] = verifySet.map((p) => ({
    label: p.label,
    role: p.role,
    signal: [p.r, p.g, p.b],
    targetXyz: targetXyzAt(p, YwRequested),
    beforeXyz: null,
    afterXyz: null,
    dEBefore: null,
    dEAfter: null,
    nearFloor: false,
  }));
  let vDone = 0;
  for (let i = 0; i < verifySet.length; i++) {
    const p = verifySet[i];
    const r = read(p, p.role === 'white' || p.role === 'black' ? FRAMES.white : FRAMES.single);
    const vp = verifyPoints[i];
    vp.beforeXyz = r.xyz;
    vp.nearFloor = r.flags.includes('near-floor');
    if (r.xyz && r.xyz[1] > 0.02) {
      vp.dEBefore = dE2000(r.xyz, vp.targetXyz, xyToXYZ(target.white, YwRequested));
    }
    await tick('before', ++vDone, verifySet.length, p.label, undefined, [p.r, p.g, p.b]);
  }
  const before = computeMetrics(verifyPoints, 'before', YwRequested, target, YwRequested);
  // Session drift: white read at the start of warm-up vs white read later in the session.
  if (whiteReads.length && verifyPoints[0].beforeXyz) {
    driftDE = dE2000(verifyPoints[0].beforeXyz, whiteReads[0], whiteReads[0]);
  }

  /* ---------------- Stage 5: solve ---------------- */
  await stage('solve', 'Model the display and solve the correction');
  const model = buildDisplayModel(nativeBlack, pre.primaries as [Vec3, Vec3, Vec3], pre.ramps);
  const solved = solveCalibration(model, target, YwRequested);
  if (solved.luminanceLimited) {
    warnings.push(
      `Target luminance ${YwRequested} cd/m² is above what the panel reaches at this white point. Clamped to ${solved.luminanceReached.toFixed(1)} cd/m².`,
    );
  }
  if (solved.whiteOutOfGamut) {
    warnings.push('Target white point lies outside the native gamut. One channel clamps to zero; expect a white point error.');
  }
  if (solved.reversals > 0) {
    warnings.push(`The LUT has ${solved.reversals} reversals along the neutral axis. Check the report before using it.`);
  }
  if (solved.clippedNodes > 0) {
    warnings.push(
      `${solved.clippedNodes} of 1331 target colors fall outside the panel gamut and are mapped toward neutral.`,
    );
  }
  await tick('solve', 1, 1, '3D LUT + white gains', {
    label: `Gains ${solved.gains.map((g) => (g * 100).toFixed(1) + '%').join(' / ')}`,
  });

  /* ---------------- Stage 6: apply ---------------- */
  await stage('apply', 'Apply calibration to the virtual display');
  display.setLut(solved.lut);
  await tick('apply', 1, 1, 'LUT installed');

  /* ---------------- Stage 7: verify ---------------- */
  await stage('verify', 'Verify with independent patches');
  const YwReached = solved.luminanceReached;
  for (let i = 0; i < verifySet.length; i++) {
    const p = verifySet[i];
    const vp = verifyPoints[i];
    vp.targetXyz = targetXyzAt(p, YwReached);
    const r = read(p, p.role === 'white' || p.role === 'black' ? FRAMES.white : FRAMES.single);
    vp.afterXyz = r.xyz;
    vp.nearFloor = vp.nearFloor || r.flags.includes('near-floor');
    if (r.xyz && r.xyz[1] > 0.02) {
      vp.dEAfter = dE2000(r.xyz, vp.targetXyz, xyToXYZ(target.white, YwReached));
    }
    if (r.xyz && before && vp.dEBefore !== null) {
      // Recompute before against the same (reached) target for a fair comparison.
      vp.dEBefore = vp.beforeXyz && vp.beforeXyz[1] > 0.02 ? dE2000(vp.beforeXyz, vp.targetXyz, xyToXYZ(target.white, YwReached)) : null;
    }
    await tick(
      'verify',
      i + 1,
      verifySet.length,
      p.label,
      {
        label: p.label,
        dE: vp.dEAfter ?? undefined,
        xyz: vp.afterXyz ?? undefined,
        target: vp.targetXyz,
      },
      [p.r, p.g, p.b],
    );
  }
  const after = computeMetrics(verifyPoints, 'after', YwReached, target, YwRequested);
  const beforeFinal = computeMetrics(verifyPoints, 'before', YwReached, target, YwRequested);

  /* ---------------- Stage 8: gates ---------------- */
  await stage('gates', 'Evaluate quality gates');
  const gates = buildGates(level, anchor!, { repeatabilityDE, driftDE }, after!, target.hdr);
  const allPassed = gates.every((g) => g.passed !== false);
  const verdict: SessionResult['verdict'] = allPassed ? 'pass' : 'fail';
  if (!allPassed) {
    const failed = gates.filter((g) => g.passed === false).map((g) => g.label).join(', ');
    warnings.push(`Gates failed: ${failed}. The profile is not installed as calibrated. Adjust hardware controls or re-check the anchor.`);
  }

  /* ---------------- Tone curve data ---------------- */
  const tone: TonePoint[] = [];
  {
    const whiteBefore = preWhite.xyz?.[1] ?? 0;
    const whiteAfter = verifyPoints[0].afterXyz?.[1] ?? 0;
    for (const g of pre.grays) {
      const sig = g.patch.r;
      const beforeRel = whiteBefore > 0 ? g.xyz[1] / whiteBefore : null;
      const afterSample = verifyPoints.find(
        (v) => v.role === 'gray' && Math.abs(v.signal[0] - sig) < 1e-6 && Math.abs(v.signal[0] - v.signal[1]) < 1e-9,
      );
      tone.push({
        signal: sig,
        targetRel: targetEotfRelative(target, sig),
        beforeRel,
        afterRel: afterSample?.afterXyz && whiteAfter > 0 ? afterSample.afterXyz[1] / whiteAfter : null,
      });
    }
    tone.sort((a, b) => a.signal - b.signal);
  }

  const result: SessionResult = {
    id: `vd-${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    software: SOFTWARE,
    simulated: true,
    level,
    levelName: TRUST_NAMES[level],
    display: {
      id: displayPreset.id,
      name: displayPreset.name,
      size: displayPreset.size,
      technology: displayPreset.technology,
      connection: displayPreset.connection,
      refreshHz: displayPreset.refreshHz,
      bitDepth: displayPreset.bitDepth,
      hdr: displayPreset.hdr,
      edid: displayPreset.edid,
    },
    phone: {
      id: phonePreset.id,
      name: phonePreset.name,
      lens: phonePreset.lens,
      sensor: phonePreset.sensor,
      osBuild: phonePreset.osBuild,
      cameraId: phonePreset.cameraId,
    },
    anchor: {
      id: anchor!.id,
      level: anchor!.level,
      instrument: anchor!.instrument,
      createdAt: anchor!.createdAt,
      validation: anchor!.validation,
      uncertaintyDE: anchor!.uncertaintyDE,
      matrix: anchor!.matrix,
    },
    target: {
      id: target.id,
      name: target.name,
      whiteName: target.whiteName,
      curve: target.curve,
      gamma: target.gamma,
      luminanceRequested: YwRequested,
      luminanceReached: YwReached,
    },
    warmup: { repeatabilityDE, driftDE },
    preflight: capability,
    native: {
      whiteXy: nativeWhiteXy,
      whiteNits: nativeWhite[1],
      blackNits: nativeBlack[1] > 0.02 ? nativeBlack[1] : null,
      primaries: primariesXy,
      peakNits: nativeWhite[1],
    },
    coverage,
    coverageLabel,
    before: beforeFinal ?? before,
    after,
    tone,
    correction: solved.correction,
    gains: solved.gains.map((g) => round(g, 6)) as Vec3,
    model: {
      gamma: model.curves.map((c) => round(c.gamma, 4)) as Vec3,
      a: model.curves.map((c) => round(c.a, 5)) as Vec3,
      residual: model.curves.map((c) => round(c.residual, 5)) as Vec3,
    },
    luminanceLimited: solved.luminanceLimited,
    whiteOutOfGamut: solved.whiteOutOfGamut,
    verify: verifyPoints,
    gates,
    diagnostic: null,
    warnings,
    rejectedReadings: rejected,
    verdict,
  };
  await emit({ type: 'done', stage: 'done', label: verdict === 'pass' ? 'Calibration passed all gates' : 'Calibration finished with failed gates' });
  return result;
}

/* ------------------------------------------------------------------ */
/* Metrics                                                              */
/* ------------------------------------------------------------------ */

function computeMetrics(
  points: VerifyPoint[],
  which: 'before' | 'after',
  Yw: number,
  target: TargetSpec,
  requestedLuminance: number,
): Metrics | null {
  const whiteRef = xyToXYZ(target.white, Yw);
  const key = which === 'before' ? 'dEBefore' : 'dEAfter';
  const xyzKey = which === 'before' ? 'beforeXyz' : 'afterXyz';
  const whitePoint = points[0];
  const whiteXyz = whitePoint[xyzKey];
  if (!whiteXyz) return null;

  const whitePointDE = dE2000(whiteXyz, whitePoint.targetXyz, whiteRef);
  // Luminance is judged against the requested level, not the clamped one.
  const lumDev = ((whiteXyz[1] - requestedLuminance) / requestedLuminance) * 100;

  const grayDEs: number[] = [];
  const colorDEs: number[] = [];
  for (const p of points) {
    const de = p[key];
    if (de === null || p.nearFloor) continue;
    if (p.role === 'gray') grayDEs.push(de);
    else if (p.role === 'verify') colorDEs.push(de);
  }
  const gray = avgMax(grayDEs);
  const color = avgMax(colorDEs);
  const all = avgMax([...grayDEs, ...colorDEs]);
  return {
    whitePointDE,
    grayAvg: gray.avg,
    grayMax: gray.max,
    colorAvg: color.avg,
    colorMax: color.max,
    overallAvg: all.avg,
    overallMax: all.max,
    luminanceMeasured: whiteXyz[1],
    luminanceTarget: requestedLuminance,
    luminanceDevPct: lumDev,
  };
}

/* ------------------------------------------------------------------ */
/* Re-exports for the UI                                                */
/* ------------------------------------------------------------------ */

export { createAnchor, findDisplay, findPhone, TARGETS };
export type { AnchorProfile, TrustLevel, TargetSpec };
