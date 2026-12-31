/**
 * Color science primitives.
 * Conventions:
 *  - CIE XYZ is relative to Y of the white = 1 unless a luminance (cd/m²) is given.
 *  - Signals are in [0, 1] unless stated.
 *  - "linear light" is display-linear RGB in [0, 1] (1 = peak of that channel).
 */
import { clamp, clamp01, matInv, matMul, matVec, type Mat3, type Vec3 } from './math';

export interface XY {
  x: number;
  y: number;
}

export interface RGBSignal {
  r: number;
  g: number;
  b: number;
}

/* ------------------------------------------------------------------ */
/* Chromaticity and XYZ                                                 */
/* ------------------------------------------------------------------ */

export const D65: XY = { x: 0.3127, y: 0.3290 };
/** D65 as used by DCI-P3 theatrical (DCI white point). */
export const DCI_WHITE: XY = { x: 0.314, y: 0.351 };

export function xyToXYZ(xy: XY, Y = 1): Vec3 {
  const y = xy.y === 0 ? 1e-12 : xy.y;
  return [(xy.x * Y) / y, Y, ((1 - xy.x - xy.y) * Y) / y];
}

export function XYZtoXy(xyz: Vec3): XY {
  const s = xyz[0] + xyz[1] + xyz[2];
  if (Math.abs(s) < 1e-14) return { x: 0, y: 0 };
  return { x: xyz[0] / s, y: xyz[1] / s };
}

/* ------------------------------------------------------------------ */
/* RGB ↔ XYZ matrices from primaries                                    */
/* ------------------------------------------------------------------ */

export interface Primaries {
  red: XY;
  green: XY;
  blue: XY;
  white: XY;
}

/**
 * Build the linear RGB → XYZ matrix for the given primaries and white.
 * Column i is the XYZ of the primary with Y scaled so that RGB (1,1,1) = white.
 */
export function rgbToXyzMatrix(p: Primaries): Mat3 {
  const pr = xyToXYZ(p.red);
  const pg = xyToXYZ(p.green);
  const pb = xyToXYZ(p.blue);
  const P: Mat3 = [pr[0], pg[0], pb[0], pr[1], pg[1], pb[1], pr[2], pg[2], pb[2]];
  const W = xyToXYZ(p.white);
  const S = matVec(matInv(P), W);
  return [
    P[0] * S[0], P[1] * S[1], P[2] * S[2],
    P[3] * S[0], P[4] * S[1], P[5] * S[2],
    P[6] * S[0], P[7] * S[1], P[8] * S[2],
  ];
}

export function linearRgbToXyz(m: Mat3, rgb: Vec3): Vec3 {
  return matVec(m, rgb);
}

/* ------------------------------------------------------------------ */
/* Transfer functions                                                   */
/* ------------------------------------------------------------------ */

/** sRGB piecewise EOTF: signal → linear. */
export function srgbToLinear(v: number): number {
  const s = clamp01(v);
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** sRGB piecewise inverse: linear → signal. */
export function linearToSrgb(l: number): number {
  const v = clamp01(l);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** Pure power EOTF: signal → linear. */
export function gammaToLinear(v: number, gamma: number): number {
  return Math.pow(clamp01(v), gamma);
}

export interface Bt1886 {
  gamma: number;
  a: number;
  b: number;
}

/** BT.1886 EOTF parameters for peak white Lw and black Lb (same unit, e.g. cd/m²). */
export function bt1886Params(Lw: number, Lb: number, gamma = 2.4): Bt1886 {
  const lw = Math.max(Lw, 0);
  const lb = clamp(Lb, 0, lw);
  if (lw <= 0) return { gamma, a: 0, b: 0 };
  const pw = Math.pow(lw, 1 / gamma);
  const pb = Math.pow(lb, 1 / gamma);
  const denom = pw - pb;
  if (denom <= 0) return { gamma, a: 0, b: 0 };
  return { gamma, a: Math.pow(denom, gamma), b: pb / denom };
}

/** BT.1886: signal → luminance in cd/m². */
export function bt1886Eval(p: Bt1886, v: number): number {
  const t = Math.max(clamp01(v) + p.b, 0);
  return p.a * Math.pow(t, p.gamma);
}

/* ---------------------------- PQ (ST 2084) ------------------------ */

export const PQ = {
  m1: 2610 / 16384,
  m2: 2523 / 32,
  c1: 3424 / 4096,
  c2: 2413 / 128,
  c3: 2392 / 128,
} as const;

/** PQ inverse EOTF: absolute luminance in cd/m² → signal [0,1]. */
export function pqEncode(luminanceNits: number): number {
  const { m1, m2, c1, c2, c3 } = PQ;
  const y = Math.max(luminanceNits, 0) / 10000;
  const ym1 = Math.pow(y, m1);
  return Math.pow((c1 + c2 * ym1) / (1 + c3 * ym1), m2);
}

/** PQ EOTF: signal [0,1] → absolute luminance in cd/m². */
export function pqDecode(signal: number): number {
  const { m1, m2, c1, c2, c3 } = PQ;
  const v = Math.pow(clamp01(signal), 1 / m2);
  const num = Math.max(v - c1, 0);
  const den = c2 - c3 * v;
  if (den <= 0) return 10000;
  return 10000 * Math.pow(num / den, 1 / m1);
}

/* ---------------------------- HLG (BT.2100) ------------------------ */

export function hlgOetf(e: number): number {
  const E = clamp01(e);
  const a = 0.17883277;
  const b = 0.28466892;
  const c = 0.55991073;
  return E <= 1 / 12 ? Math.sqrt(3 * E) : a * Math.log(12 * E - b) + c;
}

export function hlgInverseOetf(v: number): number {
  const s = clamp01(v);
  const a = 0.17883277;
  const b = 0.28466892;
  const c = 0.55991073;
  return s <= 0.5 ? (s * s) / 3 : (Math.exp((s - c) / a) + b) / 12;
}

/** HLG OOTF: scene-linear RGB → display luminance (cd/m²) for a nominal peak. */
export function hlgOotf(sceneLinear: Vec3, nominalPeak: number): Vec3 {
  const y = 0.2627 * sceneLinear[0] + 0.678 * sceneLinear[1] + 0.0593 * sceneLinear[2];
  const ys = Math.max(y, 1e-9);
  const gamma = 1.2;
  return sceneLinear.map((c) => nominalPeak * Math.pow(ys, gamma - 1) * c) as Vec3;
}

/* ------------------------------------------------------------------ */
/* CIE Lab / Luv and adaptation                                         */
/* ------------------------------------------------------------------ */

export function XYZtoLab(xyz: Vec3, white: Vec3 = xyToXYZ(D65)): Vec3 {
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(xyz[0] / white[0]);
  const fy = f(xyz[1] / white[1]);
  const fz = f(xyz[2] / white[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function LabToXYZ(lab: Vec3, white: Vec3 = xyToXYZ(D65)): Vec3 {
  const fy = (lab[0] + 16) / 116;
  const fx = lab[1] / 500 + fy;
  const fz = fy - lab[2] / 200;
  const inv = (t: number) => (t > 6 / 29 ? t * t * t : (116 * t - 16) / (24389 / 27));
  return [inv(fx) * white[0], inv(fy) * white[1], inv(fz) * white[2]];
}

export function XYZtoLuv(xyz: Vec3, white: Vec3 = xyToXYZ(D65)): Vec3 {
  const d = xyz[0] + 15 * xyz[1] + 3 * xyz[2];
  const dw = white[0] + 15 * white[1] + 3 * white[2];
  const y = xyz[1] / white[1];
  const L = y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
  if (Math.abs(d) < 1e-14) return [L, 0, 0];
  const u = (4 * xyz[0]) / d;
  const v = (9 * xyz[1]) / d;
  const un = (4 * white[0]) / dw;
  const vn = (9 * white[1]) / dw;
  return [L, 13 * L * (u - un), 13 * L * (v - vn)];
}

export function LuvToXYZ(luv: Vec3, white: Vec3 = xyToXYZ(D65)): Vec3 {
  const [L, u, v] = luv;
  if (L <= 1e-9) return [0, 0, 0];
  const dw = white[0] + 15 * white[1] + 3 * white[2];
  const un = (4 * white[0]) / dw;
  const vn = (9 * white[1]) / dw;
  const up = u / (13 * L) + un;
  const vp = v / (13 * L) + vn;
  const Y = L > 8 ? white[1] * Math.pow((L + 16) / 116, 3) : white[1] * L * 27 / 24389;
  if (Math.abs(vp) < 1e-14) return [0, Y, 0];
  const X = (Y * 9 * up) / (4 * vp);
  const Z = (Y * (12 - 3 * up - 20 * vp)) / (4 * vp);
  return [X, Y, Z];
}

/** Bradford chromatic adaptation matrix from source white to destination white. */
export function bradfordMatrix(fromWhite: XY, toWhite: XY): Mat3 {
  const M: Mat3 = [
    0.8951, 0.2664, -0.1614,
    -0.7502, 1.7135, 0.0367,
    0.0389, -0.0685, 1.0296,
  ];
  const Minv = matInv(M);
  const s = matVec(M, xyToXYZ(fromWhite));
  const d = matVec(M, xyToXYZ(toWhite));
  const diag: Mat3 = [d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]];
  return matMul(Minv, matMul(diag, M));
}

export function adaptXyz(xyz: Vec3, fromWhite: XY, toWhite: XY): Vec3 {
  return matVec(bradfordMatrix(fromWhite, toWhite), xyz);
}

/* ------------------------------------------------------------------ */
/* Color difference                                                     */
/* ------------------------------------------------------------------ */

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

function hueAngleDeg(b: number, ap: number): number {
  if (b === 0 && ap === 0) return 0;
  const h = Math.atan2(b, ap) * DEG;
  return h < 0 ? h + 360 : h;
}

/** CIEDE2000 between two CIE Lab colors. kL = kC = kH = 1. */
export function deltaE2000(lab1: Vec3, lab2: Vec3): number {
  const [L1, a1, b1] = lab1;
  const [L2, a2, b2] = lab2;

  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + Math.pow(25, 7))));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const h1p = hueAngleDeg(b1, a1p);
  const h2p = hueAngleDeg(b2, a2p);

  const dLp = L2 - L1;
  const dCp = C2p - C1p;

  const Cprod = C1p * C2p;
  let dhp = 0;
  if (Cprod !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(Cprod) * Math.sin((dhp / 2) * RAD);

  const Lbarp = (L1 + L2) / 2;
  const Cbarp = (C1p + C2p) / 2;

  let hbarp: number;
  if (Cprod === 0) {
    hbarp = h1p + h2p;
  } else if (Math.abs(h1p - h2p) <= 180) {
    hbarp = (h1p + h2p) / 2;
  } else if (h1p + h2p < 360) {
    hbarp = (h1p + h2p + 360) / 2;
  } else {
    hbarp = (h1p + h2p - 360) / 2;
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * RAD) +
    0.24 * Math.cos(2 * hbarp * RAD) +
    0.32 * Math.cos((3 * hbarp + 6) * RAD) -
    0.2 * Math.cos((4 * hbarp - 63) * RAD);

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + Math.pow(25, 7)));
  const L50 = (Lbarp - 50) * (Lbarp - 50);
  const SL = 1 + (0.015 * L50) / Math.sqrt(20 + L50);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * RAD) * RC;

  const tL = dLp / SL;
  const tC = dCp / SC;
  const tH = dHp / SH;
  return Math.sqrt(tL * tL + tC * tC + tH * tH + RT * tC * tH);
}

/** CIEDE2000 between two XYZ colors (Lab uses the given reference white). */
export function deltaE2000Xyz(xyz1: Vec3, xyz2: Vec3, white: Vec3 = xyToXYZ(D65)): number {
  return deltaE2000(XYZtoLab(xyz1, white), XYZtoLab(xyz2, white));
}

/* ---------------------------- ICtCp / ΔE ITP (BT.2124) ------------ */

const XYZ_TO_LMS: Mat3 = [
  0.3592, 0.6976, -0.0358,
  -0.1922, 1.1004, 0.0755,
  0.0070, 0.0749, 0.8434,
];

const LMS_TO_ICTCP: Mat3 = [
  2048 / 4096, 2048 / 4096, 0,
  6610 / 4096, -13613 / 4096, 7003 / 4096,
  17933 / 4096, -17390 / 4096, -543 / 4096,
];

/** XYZ (cd/m², D65) → ICtCp. */
export function xyzToIctcp(xyzNits: Vec3): Vec3 {
  const lms = matVec(XYZ_TO_LMS, xyzNits);
  const lmsP: Vec3 = [pqEncode(lms[0]), pqEncode(lms[1]), pqEncode(lms[2])];
  return matVec(LMS_TO_ICTCP, lmsP);
}

/** ΔE ITP (Rec. ITU-R BT.2124), inputs in cd/m². */
export function deltaEITP(xyz1Nits: Vec3, xyz2Nits: Vec3): number {
  const a = xyzToIctcp(xyz1Nits);
  const b = xyzToIctcp(xyz2Nits);
  const dI = a[0] - b[0];
  const dCt = a[1] - b[1];
  const dCp = a[2] - b[2];
  return 720 * Math.sqrt(dI * dI + 0.25 * dCt * dCt + dCp * dCp);
}

/* ------------------------------------------------------------------ */
/* Gamut coverage (CIE xy triangle intersection)                        */
/* ------------------------------------------------------------------ */

function polyArea(pts: XY[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/** Clip a convex polygon against the half-plane left of the edge a→b (CCW). */
function clipHalfPlane(poly: XY[], a: XY, b: XY): XY[] {
  const out: XY[] = [];
  const side = (p: XY) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const sc = side(cur);
    const sp = side(prev);
    if (sc >= 0) {
      if (sp < 0) {
        const t = sp / (sp - sc);
        out.push({ x: prev.x + t * (cur.x - prev.x), y: prev.y + t * (cur.y - prev.y) });
      }
      out.push(cur);
    } else if (sp >= 0) {
      const t = sp / (sp - sc);
      out.push({ x: prev.x + t * (cur.x - prev.x), y: prev.y + t * (cur.y - prev.y) });
    }
  }
  return out;
}

export function orientCcw(tri: XY[]): XY[] {
  let s = 0;
  for (let i = 0; i < tri.length; i++) {
    const p = tri[i];
    const q = tri[(i + 1) % tri.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s >= 0 ? tri : [...tri].reverse();
}

/**
 * Gamut coverage: area(display ∩ target) / area(target), in CIE xy.
 * Both triangles are given as [red, green, blue] xy points.
 */
export function gamutCoverage(display: XY[], target: XY[]): number {
  const d = orientCcw(display);
  const t = orientCcw(target);
  let inter = d;
  for (let i = 0; i < t.length && inter.length > 0; i++) {
    inter = clipHalfPlane(inter, t[i], t[(i + 1) % t.length]);
  }
  const ta = polyArea(t);
  if (ta <= 0) return 0;
  return clamp01(polyArea(inter) / ta);
}

/** Gamut area as a fraction of the CIE 1931 xy diagram area (0.3376 for full spectral locus use is rarely used; here: area in xy units ×100). */
export function xyTriangleArea(tri: XY[]): number {
  return polyArea(tri);
}

/* ------------------------------------------------------------------ */
/* Display RGB helpers                                                  */
/* ------------------------------------------------------------------ */

/** Convert XYZ (Y relative to white = 1) to 8-bit display RGB (clamped). */
export function xyzToDisplayRgb8(xyz: Vec3, m: Mat3): [number, number, number] {
  const lin = matVec(matInv(m), xyz);
  return lin.map((c) => Math.round(linearToSrgb(clamp01(c)) * 255)) as [number, number, number];
}

/* ------------------------------------------------------------------ */
/* Correlated colour temperature                                       */
/* ------------------------------------------------------------------ */

/**
 * Correlated colour temperature of an xy chromaticity, in kelvin.
 *
 * McCamy's (1992) cubic approximation of the CIE 1931 planckian locus:
 *
 *   n  = (x - 0.3320) / (y - 0.1858)
 *   CT = -449 n³ + 3525 n² - 6823.3 n + 5520.33
 *
 * It reproduces the standard anchors — illuminant A → 2856 K, D50 → 5001 K,
 * D65 → 6505 K — and stays within roughly ±20 K of the true locus over
 * 2000–10000 K. Outside that range treat the number as indicative only.
 *
 * Always quote it together with the xy uncertainty that produced it: near D65
 * an error of 0.001 in x is about ±80 K, so a camera-derived white point
 * rarely justifies quoting a colour temperature closer than ±100 K.
 */
export function cctFromXy(xy: XY): number {
  const n = (xy.x - 0.3320) / (xy.y - 0.1858);
  return -449 * n * n * n + 3525 * n * n - 6823.3 * n + 5520.33;
}

/** CIE 1976 UCS (u′, v′) of an xy chromaticity. */
export function xyToUv(xy: XY): XY {
  const d = -2 * xy.x + 12 * xy.y + 3;
  if (!(Math.abs(d) > 1e-9)) return { x: 0, y: 0 };
  return { x: (4 * xy.x) / d, y: (9 * xy.y) / d };
}

/**
 * Distance between two chromaticities in CIE 1976 UCS (u′v′).
 * About 0.0015 u′v′ is the conventional just-noticeable difference for a
 * white point, which makes this the right unit for quoting white-point error.
 */
export function deltaUV(a: XY, b: XY): number {
  const p = xyToUv(a);
  const q = xyToUv(b);
  return Math.hypot(p.x - q.x, p.y - q.y);
}
