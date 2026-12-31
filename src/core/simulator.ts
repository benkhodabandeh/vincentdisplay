/**
 * Virtual hardware for development and for the demo session.
 *
 * Everything here is a SIMULATION. It follows the blueprint model:
 *  - A display is an additive three-primary mixer with real panel behaviour
 *    (per-channel gamma, black lift, WOLED white boost, drift, brightness limiting).
 *  - A phone camera is a linear three-channel sensor with spectral mismatch,
 *    noise, black offset and flicker, exposed in RAW.
 *  - A reference anchor is a 3×3 matrix (camera response → XYZ in cd/m²) that was
 *    once measured against a spectroradiometer for one phone + lens + display.
 *
 * Readings are deterministic for a given seed, so every report can be reproduced.
 */
import {
  D65,
  type Primaries,
  type XY,
  deltaE2000,
  rgbToXyzMatrix,
  xyToXYZ,
  XYZtoLab,
  XYZtoXy,
  type RGBSignal,
} from './color';
import { clamp01, matInv, matMul, matVec, type Mat3, type Vec3 } from './math';
import { sampleLut3D, type Lut3D } from './lut';
import { seededRandom } from './targets';

/* ------------------------------------------------------------------ */
/* Presets                                                              */
/* ------------------------------------------------------------------ */

export interface DisplayPreset {
  id: string;
  name: string;
  size: string;
  technology: 'IPS LCD' | 'Wide-gamut LCD' | 'Mini-LED' | 'QD-OLED' | 'WOLED';
  connection: string;
  refreshHz: number;
  bitDepth: number;
  hdr: boolean;
  native: Primaries;
  peak: number;
  black: number;
  gamma: [number, number, number];
  blackLift: number;
  whiteBoost: number;
  abl: number;
  driftPerMin: number;
  edid: string;
  note: string;
}

const sRGBish: Primaries = {
  red: { x: 0.643, y: 0.328 },
  green: { x: 0.298, y: 0.605 },
  blue: { x: 0.149, y: 0.058 },
  white: D65,
};

const p3ish: Primaries = {
  red: { x: 0.686, y: 0.312 },
  green: { x: 0.262, y: 0.696 },
  blue: { x: 0.146, y: 0.054 },
  white: D65,
};

const wideP3: Primaries = {
  red: { x: 0.69, y: 0.308 },
  green: { x: 0.255, y: 0.705 },
  blue: { x: 0.145, y: 0.052 },
  white: D65,
};

const woled: Primaries = {
  red: { x: 0.686, y: 0.314 },
  green: { x: 0.268, y: 0.692 },
  blue: { x: 0.148, y: 0.054 },
  white: D65,
};

export const VIRTUAL_DISPLAYS: DisplayPreset[] = [
  {
    id: 'lumen-27-ips',
    name: 'Lumen 27',
    size: '27" · 2560 × 1440',
    technology: 'IPS LCD',
    connection: 'DisplayPort 1.4',
    refreshHz: 165,
    bitDepth: 8,
    hdr: false,
    native: sRGBish,
    peak: 320,
    black: 0.12,
    gamma: [2.18, 2.26, 2.12],
    blackLift: 0,
    whiteBoost: 0,
    abl: 0,
    driftPerMin: 0.0005,
    edid: 'LUM270-IPS-4F2A',
    note: 'Standard sRGB-class office and gaming panel.',
  },
  {
    id: 'lumen-32-wide',
    name: 'Lumen 32 Wide',
    size: '32" · 3840 × 2160',
    technology: 'Wide-gamut LCD',
    connection: 'DisplayPort 1.4',
    refreshHz: 144,
    bitDepth: 10,
    hdr: true,
    native: p3ish,
    peak: 460,
    black: 0.09,
    gamma: [2.2, 2.16, 2.22],
    blackLift: 0.004,
    whiteBoost: 0,
    abl: 0,
    driftPerMin: 0.0006,
    edid: 'LUM320-QD-91C7',
    note: 'Wide-gamut quantum-dot backlight with a 10-bit panel.',
  },
  {
    id: 'nova-34-miniled',
    name: 'Nova 34 Mini-LED',
    size: '34" · 3440 × 1440',
    technology: 'Mini-LED',
    connection: 'DisplayPort 2.1',
    refreshHz: 240,
    bitDepth: 10,
    hdr: true,
    native: wideP3,
    peak: 1200,
    black: 0.02,
    gamma: [2.21, 2.19, 2.2],
    blackLift: 0.003,
    whiteBoost: 0,
    abl: 0.05,
    driftPerMin: 0.0004,
    edid: 'NOV340-ML-2D18',
    note: 'High-brightness mini-LED with local dimming.',
  },
  {
    id: 'noir-27-qdoled',
    name: 'Noir 27 QD-OLED',
    size: '27" · 2560 × 1440',
    technology: 'QD-OLED',
    connection: 'DisplayPort 1.4',
    refreshHz: 240,
    bitDepth: 10,
    hdr: true,
    native: p3ish,
    peak: 430,
    black: 0.0005,
    gamma: [2.19, 2.17, 2.2],
    blackLift: 0,
    whiteBoost: 0,
    abl: 0.18,
    driftPerMin: 0.0005,
    edid: 'NOI270-OD-7B03',
    note: 'Quantum-dot OLED with strong per-pixel contrast.',
  },
  {
    id: 'aurora-42-woled',
    name: 'Aurora 42 WOLED',
    size: '42" · 3840 × 2160',
    technology: 'WOLED',
    connection: 'HDMI 2.1',
    refreshHz: 138,
    bitDepth: 10,
    hdr: true,
    native: woled,
    peak: 760,
    black: 0.0003,
    gamma: [2.13, 2.16, 2.1],
    blackLift: 0,
    whiteBoost: 0.07,
    abl: 0.24,
    driftPerMin: 0.0007,
    edid: 'AUR420-WO-E5F1',
    note: 'White sub-pixel OLED. The white path needs separate care.',
  },
];

export interface PhonePreset {
  id: string;
  name: string;
  lens: string;
  sensor: string;
  rawBitDepth: number;
  iso: number;
  aperture: string;
  exposureMs: number;
  /** Spectral mismatch: camera RGB (linear) = k · sensitivity · XYZ */
  mismatch: Mat3;
  noiseRel: number;
  darkNoise: number;
  blackOffset: number;
  flicker: number;
  osBuild: string;
  cameraId: string;
  note: string;
}

/** Camera RGB response to XYZ light. All entries are positive, like real CFA filters. */
const BASE_CAMERA: Mat3 = [
  1.4, 0.55, 0.1,
  0.35, 1.15, 0.2,
  0.1, 0.35, 1.6,
];

function mixedSensitivity(mix: Mat3): Mat3 {
  return matMul(mix, BASE_CAMERA);
}

export const VIRTUAL_PHONES: PhonePreset[] = [
  {
    id: 'pixel-9-pro-main',
    name: 'Pixel 9 Pro · main',
    lens: '23 mm equiv · f/1.7',
    sensor: 'RAW_SENSOR · 12-bit',
    rawBitDepth: 12,
    iso: 100,
    aperture: 'f/1.7 fixed',
    exposureMs: 100,
    mismatch: mixedSensitivity([0.92, 0.08, 0, 0.06, 0.9, 0.04, 0, 0.1, 0.9]),
    noiseRel: 0.00045,
    darkNoise: 0.00003,
    blackOffset: 0.0004,
    flicker: 0.00025,
    osBuild: 'AP4A.250105.002',
    cameraId: '0',
    note: 'Virtual RAW camera. Linear to within 0.4%.',
  },
  {
    id: 'galaxy-s25-main',
    name: 'Galaxy S25 · main',
    lens: '24 mm equiv · f/1.8',
    sensor: 'RAW_SENSOR · 12-bit',
    rawBitDepth: 12,
    iso: 50,
    aperture: 'f/1.8 fixed',
    exposureMs: 100,
    mismatch: mixedSensitivity([0.9, 0.1, 0, 0.05, 0.88, 0.07, 0, 0.09, 0.91]),
    noiseRel: 0.0006,
    darkNoise: 0.00004,
    blackOffset: 0.0006,
    flicker: 0.0004,
    osBuild: 'UP1A.231005.007',
    cameraId: '0',
    note: 'Virtual RAW camera. Slightly higher read noise.',
  },
];

export function findDisplay(id: string): DisplayPreset | undefined {
  return VIRTUAL_DISPLAYS.find((d) => d.id === id);
}

export function findPhone(id: string): PhonePreset | undefined {
  return VIRTUAL_PHONES.find((p) => p.id === id);
}

/* ------------------------------------------------------------------ */
/* Anchor profiles                                                      */
/* ------------------------------------------------------------------ */

export type TrustLevel = 'A' | 'B' | 'C';

export interface AnchorProfile {
  id: string;
  level: 'A' | 'B';
  phoneId: string;
  phoneName: string;
  displayId: string;
  displayName: string;
  technology: string;
  instrument: string;
  createdAt: string;
  /** camera response (0..1) → XYZ in cd/m² */
  matrix: Mat3;
  validation: { patches: number; avgDE: number; maxDE: number };
  /** 1-sigma uncertainty in ΔE2000 terms, used for Level B. */
  uncertaintyDE: number;
  note: string;
}

/** True RAW camera response (0..1, no noise) for a light XYZ on a display. */
export function rawSignal(phone: PhonePreset, display: DisplayPreset, xyz: Vec3): Vec3 {
  const k = cameraGain(phone, display);
  return matVec(phone.mismatch, xyz).map((c) => Math.max(0, c) * k) as Vec3;
}

/** Calibration constant: white at the display's peak lands at 0.8 of RAW full scale. */
function cameraGain(phone: PhonePreset, display: DisplayPreset): number {
  const peakWhite = xyToXYZ(D65, display.peak);
  const cam = matVec(phone.mismatch, peakWhite);
  return 0.8 / Math.max(cam[0], cam[1], cam[2]);
}

function gaussian(rnd: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/* ------------------------------------------------------------------ */
/* Virtual display                                                      */
/* ------------------------------------------------------------------ */

export class VirtualDisplay {
  readonly preset: DisplayPreset;
  private lut: Lut3D | null = null;
  /** Simulated session clock in minutes; advances with every patch shown. */
  private simMinutes = 0;
  /** Simulated time one patch stays on screen, in minutes. */
  readonly patchMinutes = 0.015;

  constructor(preset: DisplayPreset) {
    this.preset = preset;
  }

  reset(): void {
    this.lut = null;
    this.simMinutes = 0;
  }

  setLut(lut: Lut3D | null): void {
    this.lut = lut;
  }

  get hasLut(): boolean {
    return this.lut !== null;
  }

  /** Simulated minutes elapsed since the session started measuring. */
  elapsedMinutes(): number {
    return this.simMinutes;
  }

  /** Requested palette signal after the installed calibration LUT. */
  private emit(sig: RGBSignal): Vec3 {
    if (!this.lut) return [sig.r, sig.g, sig.b];
    return sampleLut3D(this.lut, sig.r, sig.g, sig.b);
  }

  /** True emitted XYZ in cd/m² for a requested signal, with drift and white boost. */
  truth(sig: RGBSignal, windowFraction = 0.1): Vec3 {
    const p = this.preset;
    const v = this.emit(sig);
    const lin: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const raw = clamp01((v[i] - p.blackLift) / (1 - p.blackLift));
      lin[i] = Math.pow(raw, p.gamma[i]);
    }
    const M = rgbToXyzMatrix(p.native);
    let xyz = matVec(M, lin);
    // WOLED white sub-pixel path: non-additive neutral boost at high levels.
    if (p.whiteBoost > 0) {
      const m = Math.min(lin[0], lin[1], lin[2]);
      const t = clamp01((m - 0.22) / 0.78);
      const boost = p.whiteBoost * t * t * (3 - 2 * t);
      const w = xyToXYZ(p.native.white, 1);
      xyz = [xyz[0] + boost * w[0], xyz[1] + boost * w[1], xyz[2] + boost * w[2]];
    }
    // Brightness limiting depends on how much of the screen is lit.
    this.simMinutes += this.patchMinutes;
    const ablGain = 1 - p.abl * clamp01((windowFraction - 0.1) / 0.9);
    const drift = 1 + p.driftPerMin * Math.min(this.simMinutes, 600);
    const scale = (p.peak / (1 + p.whiteBoost)) * ablGain * drift;
    const black = xyToXYZ(p.native.white, p.black);
    return [
      xyz[0] * scale + black[0],
      xyz[1] * scale + black[1],
      xyz[2] * scale + black[2],
    ];
  }
}

/* ------------------------------------------------------------------ */
/* Virtual phone (RAW sensor)                                           */
/* ------------------------------------------------------------------ */

export interface SensorReading {
  cameraRgb: Vec3;
  /** XYZ in cd/m², or null when the trust level has no anchor (Level C). */
  xyz: Vec3 | null;
  uncertainty: Vec3;
  stdError: number;
  frames: number;
  flags: string[];
}

export interface PhoneCapabilityReport {
  phoneId: string;
  phoneName: string;
  osBuild: string;
  cameraId: string;
  rawFormat: string;
  rawBitDepth: number;
  cfa: string;
  iso: number;
  aperture: string;
  exposureMs: number;
  ois: boolean;
  lensShadingApplied: boolean;
  linearityErrorPct: number;
  flicker: { detected: boolean; hz: number; ripplePct: number };
  noiseFloorNits: number;
  lens: string;
}

export class VirtualPhone {
  readonly preset: PhonePreset;
  private rnd: () => number;

  constructor(preset: PhonePreset, seed = 0x56494e43) {
    this.preset = preset;
    this.rnd = seededRandom(seed);
  }

  reseed(seed: number): void {
    this.rnd = seededRandom(seed);
  }

  capability(display: DisplayPreset): PhoneCapabilityReport {
    const p = this.preset;
    const oled = display.technology === 'QD-OLED' || display.technology === 'WOLED';
    return {
      phoneId: p.id,
      phoneName: p.name,
      osBuild: p.osBuild,
      cameraId: p.cameraId,
      rawFormat: 'RAW_SENSOR',
      rawBitDepth: p.rawBitDepth,
      cfa: 'RGGB',
      iso: p.iso,
      aperture: p.aperture,
      exposureMs: p.exposureMs,
      ois: false,
      lensShadingApplied: false,
      linearityErrorPct: Math.abs(p.noiseRel * 40),
      flicker: oled
        ? { detected: true, hz: 240, ripplePct: p.flicker * 60 }
        : { detected: false, hz: 0, ripplePct: p.flicker * 30 },
      noiseFloorNits: p.darkNoise * display.peak * 2,
      lens: p.lens,
    };
  }

  /** One RAW frame: linear camera response + black offset + noise + flicker. */
  private frame(xyz: Vec3, display: DisplayPreset): Vec3 {
    const p = this.preset;
    const k = cameraGain(p, display);
    const lin = matVec(p.mismatch, xyz).map((c) => c * k) as Vec3;
    const flick = 1 + p.flicker * gaussian(this.rnd);
    const out: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const signal = Math.max(lin[i], 0) * flick;
      const shot = p.noiseRel * Math.sqrt(signal * 0.5 + 0.0002) * gaussian(this.rnd);
      const dark = p.darkNoise * gaussian(this.rnd);
      // The black level (p.blackOffset) is subtracted by the RAW pipeline, as on a real phone.
      out[i] = signal + shot + dark;
    }
    return out;
  }

  /**
   * Read a patch: average `frames` RAW frames, report the mean camera response,
   * its standard error, and (when anchored) XYZ in cd/m².
   */
  read(
    display: VirtualDisplay,
    truthXyz: Vec3,
    opts: { frames: number; level: TrustLevel; anchor: AnchorProfile | null },
  ): SensorReading {
    const n = Math.max(1, opts.frames);
    const mean: Vec3 = [0, 0, 0];
    const m2: Vec3 = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const f = this.frame(truthXyz, display.preset);
      for (let c = 0; c < 3; c++) {
        const d = f[c] - mean[c];
        mean[c] += d / (i + 1);
        m2[c] += d * (f[c] - mean[c]);
      }
    }
    const sigma: Vec3 = [0, 0, 0];
    let relSe = 0;
    for (let c = 0; c < 3; c++) {
      sigma[c] = n > 1 ? Math.sqrt(m2[c] / (n - 1) / n) : 0;
      relSe = Math.max(relSe, sigma[c] / Math.max(mean[c], 0.002));
    }
    const flags: string[] = [];
    let xyz: Vec3 | null = null;
    let uncertainty: Vec3 = [0, 0, 0];
    if (opts.level !== 'C' && opts.anchor) {
      const M = opts.anchor.matrix;
      const x = matVec(M, mean);
      xyz = x;
      const a = matVec(M, sigma);
      const model = opts.anchor.level === 'B' ? opts.anchor.uncertaintyDE : 0;
      uncertainty = [
        Math.abs(a[0]) + (model / 100) * Math.max(x[1], 0.05),
        Math.abs(a[1]) + (model / 100) * Math.max(x[1], 0.05),
        Math.abs(a[2]) + (model / 100) * Math.max(x[1], 0.05),
      ];
      if (x[1] < 0.05) flags.push('near-floor');
    }
    if (mean[0] > 0.98 || mean[1] > 0.98 || mean[2] > 0.98) flags.push('clipped');
    if (relSe > 0.01) flags.push('noisy');
    return { cameraRgb: mean, xyz, uncertainty, stdError: relSe, frames: n, flags };
  }
}

/* ------------------------------------------------------------------ */
/* Reference anchoring (Level A) and spectral model (Level B)           */
/* ------------------------------------------------------------------ */

export function createAnchor(
  phone: PhonePreset,
  display: DisplayPreset,
  level: 'A' | 'B',
  seed = 0xa4c40a,
): AnchorProfile {
  const rnd = seededRandom(seed);
  const k = cameraGain(phone, display);
  const ideal = matInv(phone.mismatch.map((v) => v * k) as Mat3);

  // Characterization noise: the fit is never perfect.
  const jitter = level === 'A' ? 0.0012 : 0.0042;
  const M = ideal.map((v) => v * (1 + jitter * gaussian(rnd))) as Mat3;

  // Validate the matrix on 24 mixed patches that were not used in the fit.
  const vDisplay = new VirtualDisplay(display);
  const vPhone = new VirtualPhone(phone, seed ^ 0x51ed);
  const errors: number[] = [];
  const whiteRef = xyToXYZ(display.native.white, display.peak);
  const patches: Array<[number, number, number]> = [
    [0.9, 0.2, 0.2], [0.2, 0.8, 0.3], [0.2, 0.4, 0.9], [0.85, 0.65, 0.2], [0.25, 0.75, 0.8], [0.8, 0.3, 0.85],
    [0.65, 0.85, 0.35], [0.9, 0.7, 0.65], [0.55, 0.35, 0.28], [0.35, 0.28, 0.65], [0.95, 0.85, 0.1], [0.1, 0.45, 0.35],
  ];
  for (let i = 0; i < 24; i++) {
    const r = 0.08 + rnd() * 0.88;
    const g = 0.08 + rnd() * 0.88;
    const b = 0.08 + rnd() * 0.88;
    const p = i < patches.length ? patches[i] : [r, g, b];
    const truth = vDisplay.truth({ r: p[0], g: p[1], b: p[2] });
    const read = vPhone.read(vDisplay, truth, { frames: 12, level: 'C', anchor: null });
    const est = matVec(M, read.cameraRgb);
    errors.push(deltaEOf(est, truth, whiteRef));
  }
  const avg = errors.reduce((a, b) => a + b, 0) / errors.length;
  const max = Math.max(...errors);

  const instrument = level === 'A' ? 'Reference spectroradiometer (simulated session)' : 'Spectral model · phone sensitivity (simulated)';

  return {
    id: `anchor-${phone.id}-${display.id}-${level}`,
    level,
    phoneId: phone.id,
    phoneName: phone.name,
    displayId: display.id,
    displayName: display.name,
    technology: display.technology,
    instrument,
    createdAt: new Date().toISOString(),
    matrix: M,
    validation: { patches: 24, avgDE: avg, maxDE: max },
    uncertaintyDE: level === 'A' ? 0.25 : 0.9,
    note:
      level === 'A'
        ? 'Valid only for this phone, lens, display and picture mode. Re-anchor after a phone update, panel change or repair.'
        : 'Estimated from the phone spectral sensitivity and a display spectral file. Stated uncertainty only; never certified.',
  };
}

/** ΔE2000 between an estimated and a reference XYZ (cd/m²), Lab referenced to the display white. */
function deltaEOf(estNits: Vec3, refNits: Vec3, whiteNits: Vec3): number {
  const la = XYZtoLab([Math.max(estNits[0], 0), Math.max(estNits[1], 0), Math.max(estNits[2], 0)], whiteNits);
  const lb = XYZtoLab([Math.max(refNits[0], 1e-6), Math.max(refNits[1], 1e-6), Math.max(refNits[2], 1e-6)], whiteNits);
  return deltaE2000(la, lb);
}

/* ------------------------------------------------------------------ */
/* Simulated display "session start" helper                             */
/* ------------------------------------------------------------------ */

export function displayNativeInfo(display: DisplayPreset): {
  whiteXy: XY;
  peakNits: number;
  blackNits: number;
  primaries: XY[];
} {
  const truthWhite = (() => {
    const vd = new VirtualDisplay(display);
    return vd.truth({ r: 1, g: 1, b: 1 });
  })();
  return {
    whiteXy: XYZtoXy(truthWhite),
    peakNits: truthWhite[1],
    blackNits: new VirtualDisplay(display).truth({ r: 0, g: 0, b: 0 })[1],
    primaries: [display.native.red, display.native.green, display.native.blue],
  };
}
