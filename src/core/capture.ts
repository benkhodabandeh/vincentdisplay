/**
 * Phone-side capture engine for the Vincent Display Android app.
 * Follows blueprint sections 3 and 4.
 *
 * Everything here is SIMULATED: a virtual RAW camera that obeys the blueprint
 * capture rules. The UI shows "SIMULATED CAMERA" while this engine runs. On a
 * real phone, the native Camera2 layer (android/) gives the same answers.
 *
 * Rules the engine follows:
 *  - RAW_SENSOR only. A phone without RAW and MANUAL_SENSOR is rejected.
 *  - Every requested setting is read back from the capture result. A mismatch
 *    fails the reading and names the cause and the next action.
 *  - Frames use a trimmed mean. Black level is subtracted. Negative noise stays.
 *  - Every reading carries its patch ID. A reading with the wrong ID is discarded.
 *  - The phone returns raw camera signal only. It never computes XYZ, nits or ΔE.
 */
import { type Vec3 } from './math';
import {
  VIRTUAL_DISPLAYS,
  VIRTUAL_PHONES,
  findPhone,
  rawSignal,
  VirtualDisplay,
  type PhonePreset,
} from './simulator';
import { seededRandom } from './targets';

/* ------------------------------------------------------------------ */
/* Limits                                                               */
/* ------------------------------------------------------------------ */

export const CAPTURE_LIMITS = {
  flickerResidualPct: 0.5,
  linearityPct: 0.5,
  ambientLux: 5,
  centerOffsetPct: 6,
  tiltDeg: 4,
  coveragePct: 70,
  noiseFloorPct: 0.25,
  whiteClipPct: 0.05,
  targetPeak: 0.55,
  minExposureMs: 4,
  maxExposureMs: 100,
  framesPerPatch: 8,
  darkFrames: 24,
  flickerExposureMs: 100,
  darkLevelDriftLsbs: 1,
} as const;

export const CAPTURE_VERSION = '0.1.0';

/* ------------------------------------------------------------------ */
/* Simulation conditions (fault injection for tests and demos)          */
/* ------------------------------------------------------------------ */

export interface SimConditions {
  /** Phone camera does not offer RAW with manual control. */
  noRaw: boolean;
  /** Strong, unsynchronised 240 Hz PWM flicker on the display. */
  pwm: boolean;
  /** Sensor response is not linear across exposure. */
  nonlinear: boolean;
  /** Daylight reaches the screen. */
  brightRoom: boolean;
  /** Phone is not centered and is tilted. */
  offCenter: boolean;
  /** Camera does not keep the locked exposure. */
  aeDrift: boolean;
  /** One reading arrives late with the previous patch ID. */
  staleId: boolean;
}

export const GOOD_CONDITIONS: SimConditions = {
  noRaw: false,
  pwm: false,
  nonlinear: false,
  brightRoom: false,
  offCenter: false,
  aeDrift: false,
  staleId: false,
};

export type ConditionKey = keyof SimConditions;

export const CONDITION_INFO: Array<{ key: ConditionKey; label: string; hint: string }> = [
  { key: 'pwm', label: 'Strong PWM flicker', hint: '240 Hz backlight modulation on the display' },
  { key: 'nonlinear', label: 'Non-linear sensor', hint: 'Response bends across exposure' },
  { key: 'brightRoom', label: 'Bright room light', hint: 'Daylight reaches the screen' },
  { key: 'offCenter', label: 'Phone off-center', hint: 'Lens moved away and tilted' },
  { key: 'aeDrift', label: 'AE lock fails', hint: 'Camera drops the locked exposure' },
  { key: 'staleId', label: 'Late reading', hint: 'One response carries the previous patch ID' },
  { key: 'noRaw', label: 'No RAW support', hint: 'Phone lacks RAW and MANUAL_SENSOR' },
];

export function activeConditions(c: SimConditions): ConditionKey[] {
  return CONDITION_INFO.filter((i) => c[i.key]).map((i) => i.key);
}

/* ------------------------------------------------------------------ */
/* Device capability report                                             */
/* ------------------------------------------------------------------ */

export type HardwareLevel = 'LIMITED' | 'FULL' | 'LEVEL_3';

export interface CameraCapabilities {
  phoneId: string;
  phoneName: string;
  manufacturer: string;
  model: string;
  osBuild: string;
  cameraId: string;
  facing: 'back';
  rawSupported: boolean;
  manualSensor: boolean;
  hardwareLevel: HardwareLevel;
  rawFormat: 'RAW_SENSOR';
  rawBitDepth: number;
  cfa: 'RGGB';
  rawSizes: string[];
  isoRange: [number, number];
  exposureRangeMs: [number, number];
  focalLengthMm: number;
  aperture: string;
  lens: string;
  ois: boolean;
  flashOff: boolean;
  lensShadingApplied: boolean;
  supportsAeLock: boolean;
  supportsAwbLock: boolean;
  note: string;
}

interface PhoneHardware {
  manufacturer: string;
  model: string;
  hardwareLevel: HardwareLevel;
  rawSizes: string[];
  isoRange: [number, number];
  exposureRangeMs: [number, number];
  focalLengthMm: number;
}

const PHONE_HARDWARE: Record<string, PhoneHardware> = {
  'pixel-9-pro-main': {
    manufacturer: 'Google',
    model: 'Pixel 9 Pro (virtual)',
    hardwareLevel: 'LEVEL_3',
    rawSizes: ['4000 × 3000', '2000 × 1500'],
    isoRange: [50, 12800],
    exposureRangeMs: [0.02, 250],
    focalLengthMm: 6.9,
  },
  'galaxy-s25-main': {
    manufacturer: 'Samsung',
    model: 'Galaxy S25 (virtual)',
    hardwareLevel: 'FULL',
    rawSizes: ['4000 × 3000', '2000 × 1500'],
    isoRange: [50, 6400],
    exposureRangeMs: [0.02, 250],
    focalLengthMm: 6.3,
  },
};

function hardwareOf(phone: PhonePreset): PhoneHardware {
  return (
    PHONE_HARDWARE[phone.id] ?? {
      manufacturer: 'Virtual',
      model: `${phone.name} (virtual)`,
      hardwareLevel: 'FULL',
      rawSizes: ['4000 × 3000'],
      isoRange: [50, 3200],
      exposureRangeMs: [0.02, 250],
      focalLengthMm: 6.5,
    }
  );
}

/* ------------------------------------------------------------------ */
/* Requested settings and read-back                                     */
/* ------------------------------------------------------------------ */

export interface CaptureRequestSettings {
  exposureMs: number;
  frameDurationMs: number;
  sensitivityIso: number;
  focusDistanceDiopters: number;
  aeLock: boolean;
  awbLock: boolean;
  afLock: boolean;
  ois: boolean;
  noiseReduction: boolean;
  edgeEnhancement: boolean;
  hotPixelCorrection: boolean;
}

export interface ReadbackRow {
  key: string;
  label: string;
  requested: string;
  applied: string;
  ok: boolean;
  info?: boolean;
}

export interface ReadbackResult {
  rows: ReadbackRow[];
  ok: boolean;
  mismatches: number;
}

const onOff = (v: boolean) => (v ? 'On' : 'Off');

/* ------------------------------------------------------------------ */
/* Check results                                                        */
/* ------------------------------------------------------------------ */

export interface DarkFrameResult {
  frames: number;
  fullScaleLsbs: number;
  pedestalLsbs: number;
  blackLevelLsbs: [number, number, number];
  frameDriftLsbs: number;
  noiseFloorLsbs: number;
  noiseFloorPct: number;
  ok: boolean;
}

export interface FlickerResult {
  detected: boolean;
  hz: number;
  modulationPct: number;
  exposureMs: number;
  residualPct: number;
  limitPct: number;
  ok: boolean;
  /** One period of the detected banding signal, normalised to −1..1. Empty when none is found. */
  band: number[];
}

export interface LinearityPoint {
  exposureMs: number;
  signal: number;
}

export interface LinearityResult {
  points: LinearityPoint[];
  slopePerMs: number;
  residualPct: number;
  limitPct: number;
  ok: boolean;
}

export interface PlacementResult {
  centerOffsetPct: number;
  tiltDeg: number;
  coveragePct: number;
  ambientLux: number;
  darkRoom: boolean;
  aligned: boolean;
  ok: boolean;
}

export interface PatchReading {
  patchId: number;
  label: string;
  frames: number;
  exposureMs: number;
  /** Trimmed mean RAW camera signal, 0..1 after black-level subtraction. */
  mean: [number, number, number];
  /** Largest relative standard error across channels, in percent. */
  stdErrorPct: number;
  /** Fraction of pixels near the white level, in percent. */
  whiteClipPct: number;
  flags: string[];
  temperatureC: number;
  accepted: boolean;
  rejectReason?: string;
}

export type PreflightId = 'capability' | 'readback' | 'dark' | 'flicker' | 'linearity' | 'placement';

interface CheckBase {
  id: PreflightId;
  title: string;
  status: 'pass' | 'fail';
  summary: string;
  cause?: string;
  action?: string;
}

export type PreflightCheck =
  | (CheckBase & { id: 'capability'; data: CameraCapabilities })
  | (CheckBase & { id: 'readback'; data: ReadbackResult })
  | (CheckBase & { id: 'dark'; data: DarkFrameResult })
  | (CheckBase & { id: 'flicker'; data: FlickerResult })
  | (CheckBase & { id: 'linearity'; data: LinearityResult })
  | (CheckBase & { id: 'placement'; data: PlacementResult });

export interface PreflightReport {
  at: string;
  phoneId: string;
  checks: PreflightCheck[];
  ok: boolean;
}

/* ------------------------------------------------------------------ */
/* Test pattern shown by the simulated PC                               */
/* ------------------------------------------------------------------ */

export interface PatternPatch {
  id: number;
  label: string;
  group: 'gray' | 'ramp' | 'color';
  r: number;
  g: number;
  b: number;
}

function buildTestPattern(): PatternPatch[] {
  const out: Omit<PatternPatch, 'id'>[] = [];
  for (const v of [0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.75, 0.9, 1]) {
    out.push({ label: `Gray ${Math.round(v * 100)}%`, group: 'gray', r: v, g: v, b: v });
  }
  const ramps: Array<['r' | 'g' | 'b', string]> = [
    ['r', 'R'],
    ['g', 'G'],
    ['b', 'B'],
  ];
  for (const [ch, name] of ramps) {
    for (const v of [0.25, 0.5, 0.75, 1]) {
      const p = { label: `${name} ${Math.round(v * 100)}%`, group: 'ramp' as const, r: 0, g: 0, b: 0 };
      p[ch] = v;
      out.push(p);
    }
  }
  const colors: Array<[number, number, number, string]> = [
    [0.9, 0.2, 0.2, 'Warm red'],
    [0.2, 0.8, 0.3, 'Leaf green'],
    [0.2, 0.4, 0.9, 'Sky blue'],
    [0.85, 0.65, 0.2, 'Amber'],
    [0.25, 0.75, 0.8, 'Teal'],
    [0.8, 0.3, 0.85, 'Violet'],
    [0.65, 0.85, 0.35, 'Lime'],
    [0.55, 0.35, 0.28, 'Skin deep'],
  ];
  for (const [r, g, b, label] of colors) out.push({ label, group: 'color', r, g, b });
  return out.map((p, id) => ({ ...p, id }));
}

/** Deterministic 31-patch set used when the phone plays a simulated PC session. */
export const MOBILE_TEST_PATTERN: PatternPatch[] = buildTestPattern();

/* ------------------------------------------------------------------ */
/* Link protocol (TCP over adb reverse on the real phone)               */
/* ------------------------------------------------------------------ */

export type PcToPhone =
  | { type: 'measure'; patchId: number; label: string; signal: [number, number, number] }
  | { type: 'end' };

export type PhoneToPc =
  | {
      type: 'reading';
      patchId: number;
      frames: number;
      exposureMs: number;
      mean: [number, number, number];
      stdErrorPct: number;
      whiteClipPct: number;
      flags: string[];
      temperatureC: number;
    }
  | { type: 'error'; patchId: number; code: string; message: string };

/** One JSON object per line, UTF-8. */
export function encodeLine(msg: PcToPhone | PhoneToPc): string {
  return `${JSON.stringify(msg)}\n`;
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isVec3(v: unknown): v is [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every(isNum);
}

/** Parse one line. Returns null for bad JSON or a message with the wrong shape. */
export function decodeLine(line: string): PcToPhone | PhoneToPc | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (m.type === 'measure') {
    if (!isNum(m.patchId) || typeof m.label !== 'string' || !isVec3(m.signal)) return null;
    return { type: 'measure', patchId: m.patchId, label: m.label, signal: m.signal };
  }
  if (m.type === 'end') return { type: 'end' };
  if (m.type === 'reading') {
    if (
      !isNum(m.patchId) ||
      !isNum(m.frames) ||
      !isNum(m.exposureMs) ||
      !isVec3(m.mean) ||
      !isNum(m.stdErrorPct) ||
      !isNum(m.whiteClipPct) ||
      !Array.isArray(m.flags) ||
      !m.flags.every((f) => typeof f === 'string') ||
      !isNum(m.temperatureC)
    ) {
      return null;
    }
    return {
      type: 'reading',
      patchId: m.patchId,
      frames: m.frames,
      exposureMs: m.exposureMs,
      mean: m.mean,
      stdErrorPct: m.stdErrorPct,
      whiteClipPct: m.whiteClipPct,
      flags: m.flags as string[],
      temperatureC: m.temperatureC,
    };
  }
  if (m.type === 'error') {
    if (!isNum(m.patchId) || typeof m.code !== 'string' || typeof m.message !== 'string') return null;
    return { type: 'error', patchId: m.patchId, code: m.code, message: m.message };
  }
  return null;
}

export function toReadingMessage(r: PatchReading): Extract<PhoneToPc, { type: 'reading' }> {
  return {
    type: 'reading',
    patchId: r.patchId,
    frames: r.frames,
    exposureMs: r.exposureMs,
    mean: [r.mean[0], r.mean[1], r.mean[2]],
    stdErrorPct: r.stdErrorPct,
    whiteClipPct: r.whiteClipPct,
    flags: r.flags,
    temperatureC: r.temperatureC,
  };
}

export interface SessionLogEntry {
  kind: 'accepted' | 'discarded' | 'error';
  patchId: number;
  text: string;
  atMs: number;
}

/**
 * PC-side collector. Every command carries a patch ID. A reading whose ID does
 * not match the patch the PC asked for is discarded, never averaged in.
 */
export class ReadingCollector {
  private expected: number | null = null;
  private startedAt = 0;
  readonly readings = new Map<number, Extract<PhoneToPc, { type: 'reading' }>>();
  readonly log: SessionLogEntry[] = [];

  start(nowMs: number): void {
    this.startedAt = nowMs;
    this.readings.clear();
    this.log.length = 0;
    this.expected = null;
  }

  expect(patchId: number): void {
    this.expected = patchId;
  }

  submit(msg: PhoneToPc): { accepted: boolean; reason?: string } {
    const atMs = Math.max(0, Date.now() - this.startedAt);
    if (msg.type === 'error') {
      const reason = `Camera error: ${msg.message} (${msg.code})`;
      this.log.push({ kind: 'error', patchId: msg.patchId, text: reason, atMs });
      return { accepted: false, reason };
    }
    if (this.expected === null) {
      const reason = `No patch is active. Reading ${msg.patchId} was discarded.`;
      this.log.push({ kind: 'discarded', patchId: msg.patchId, text: reason, atMs });
      return { accepted: false, reason };
    }
    if (msg.patchId !== this.expected) {
      const reason = `Wrong patch ID: ${msg.patchId} arrived for patch ${this.expected}. The reading was discarded.`;
      this.log.push({ kind: 'discarded', patchId: msg.patchId, text: reason, atMs });
      return { accepted: false, reason };
    }
    if (this.readings.has(msg.patchId)) {
      const reason = `Duplicate reading for patch ${msg.patchId}. The second one was discarded.`;
      this.log.push({ kind: 'discarded', patchId: msg.patchId, text: reason, atMs });
      return { accepted: false, reason };
    }
    this.readings.set(msg.patchId, msg);
    this.log.push({ kind: 'accepted', patchId: msg.patchId, text: `Patch ${msg.patchId} accepted · ${msg.frames} frames`, atMs });
    return { accepted: true };
  }
}

/* ------------------------------------------------------------------ */
/* Small numeric helpers                                                */
/* ------------------------------------------------------------------ */

function gaussian(rnd: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Standard normal CDF (Abramowitz & Stegun 26.2.17). */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

function trimmedMean(values: number[]): number {
  const n = values.length;
  if (n === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const drop = n >= 6 ? 1 : 0;
  let sum = 0;
  for (let i = drop; i < n - drop; i++) sum += s[i];
  return sum / (n - 2 * drop);
}

/** Exposure that puts the brightest channel at the target peak. */
export function chooseExposureMs(signalAt100Ms: Vec3): number {
  const peak = Math.max(signalAt100Ms[0], signalAt100Ms[1], signalAt100Ms[2], 1e-4);
  const t = (CAPTURE_LIMITS.targetPeak / peak) * 100;
  return clamp(Math.floor(t * 2) / 2, CAPTURE_LIMITS.minExposureMs, CAPTURE_LIMITS.maxExposureMs);
}

/* ------------------------------------------------------------------ */
/* Virtual RAW camera                                                   */
/* ------------------------------------------------------------------ */

export class VirtualRawCamera {
  readonly phone: PhonePreset;
  readonly conditions: SimConditions;
  private ambient = 31.4;
  private readonly rnd: () => number;
  private readonly seed: number;
  private readonly display: VirtualDisplay;

  constructor(phone: PhonePreset, conditions: SimConditions = GOOD_CONDITIONS, seed = 0x56494c41) {
    this.phone = phone;
    this.conditions = conditions;
    this.seed = seed >>> 0;
    this.rnd = seededRandom(this.seed);
    // The simulated PC shows the test pattern on a virtual SDR display.
    this.display = new VirtualDisplay(VIRTUAL_DISPLAYS[0]);
  }

  /** Current sensor temperature in °C. */
  get temperatureC(): number {
    return r1(this.ambient);
  }

  capabilityReport(): CameraCapabilities {
    const p = this.phone;
    const hw = hardwareOf(p);
    const broken = this.conditions.noRaw;
    return {
      phoneId: p.id,
      phoneName: p.name,
      manufacturer: hw.manufacturer,
      model: hw.model,
      osBuild: p.osBuild,
      cameraId: p.cameraId,
      facing: 'back',
      rawSupported: !broken,
      manualSensor: !broken,
      hardwareLevel: broken ? 'LIMITED' : hw.hardwareLevel,
      rawFormat: 'RAW_SENSOR',
      rawBitDepth: p.rawBitDepth,
      cfa: 'RGGB',
      rawSizes: hw.rawSizes,
      isoRange: hw.isoRange,
      exposureRangeMs: hw.exposureRangeMs,
      focalLengthMm: hw.focalLengthMm,
      aperture: p.aperture,
      lens: p.lens,
      ois: false,
      flashOff: true,
      lensShadingApplied: false,
      supportsAeLock: !broken,
      supportsAwbLock: !broken,
      note: p.note,
    };
  }

  requestedSettings(): CaptureRequestSettings {
    return {
      exposureMs: CAPTURE_LIMITS.flickerExposureMs,
      frameDurationMs: CAPTURE_LIMITS.flickerExposureMs,
      sensitivityIso: this.phone.iso,
      focusDistanceDiopters: 0,
      aeLock: true,
      awbLock: true,
      afLock: true,
      ois: false,
      noiseReduction: false,
      edgeEnhancement: false,
      hotPixelCorrection: false,
    };
  }

  /** Values the simulated camera reports back from the capture result. */
  appliedSettings(req: CaptureRequestSettings): CaptureRequestSettings {
    if (!this.conditions.aeDrift) return { ...req };
    return {
      ...req,
      exposureMs: 4.2,
      frameDurationMs: 16.7,
      sensitivityIso: 640,
      aeLock: false,
    };
  }

  readback(req: CaptureRequestSettings): ReadbackResult {
    const app = this.appliedSettings(req);
    const exp = (v: number) => `${v.toFixed(1)} ms`;
    const rows: ReadbackRow[] = [
      { key: 'exposureMs', label: 'Exposure time', requested: exp(req.exposureMs), applied: exp(app.exposureMs), ok: req.exposureMs === app.exposureMs },
      { key: 'frameDurationMs', label: 'Frame duration', requested: exp(req.frameDurationMs), applied: exp(app.frameDurationMs), ok: req.frameDurationMs === app.frameDurationMs },
      { key: 'sensitivityIso', label: 'Sensitivity', requested: `ISO ${req.sensitivityIso}`, applied: `ISO ${app.sensitivityIso}`, ok: req.sensitivityIso === app.sensitivityIso },
      { key: 'focusDistanceDiopters', label: 'Focus distance', requested: '0.00 D · fixed', applied: '0.00 D · fixed', ok: true },
      { key: 'aeLock', label: 'Auto exposure', requested: onOff(req.aeLock), applied: onOff(app.aeLock), ok: req.aeLock === app.aeLock },
      { key: 'awbLock', label: 'Auto white balance', requested: onOff(req.awbLock), applied: onOff(app.awbLock), ok: req.awbLock === app.awbLock },
      { key: 'afLock', label: 'Auto focus', requested: onOff(req.afLock), applied: onOff(app.afLock), ok: req.afLock === app.afLock },
      { key: 'ois', label: 'Optical stabilisation', requested: onOff(req.ois), applied: onOff(app.ois), ok: req.ois === app.ois },
      { key: 'noiseReduction', label: 'Noise reduction', requested: onOff(req.noiseReduction), applied: onOff(app.noiseReduction), ok: req.noiseReduction === app.noiseReduction },
      { key: 'edgeEnhancement', label: 'Edge enhancement', requested: onOff(req.edgeEnhancement), applied: onOff(app.edgeEnhancement), ok: req.edgeEnhancement === app.edgeEnhancement },
      { key: 'hotPixelCorrection', label: 'Hot pixel correction', requested: onOff(req.hotPixelCorrection), applied: onOff(app.hotPixelCorrection), ok: req.hotPixelCorrection === app.hotPixelCorrection },
      { key: 'lensShading', label: 'Lens shading map', requested: 'Recorded', applied: 'Applied to RAW', ok: true, info: true },
    ];
    const mismatches = rows.filter((r) => !r.ok).length;
    return { rows, ok: mismatches === 0, mismatches };
  }

  /** Covered-sensor dark frames: black level and noise floor. */
  darkFrames(): DarkFrameResult {
    const rnd = seededRandom(this.seed ^ 0xda2c);
    const bits = this.phone.rawBitDepth;
    const fullScaleLsbs = Math.pow(2, bits) - 1;
    const pedestalLsbs = bits === 12 ? 64 : 16;
    const offset = this.phone.blackOffset * fullScaleLsbs;
    const blackLevelLsbs = [0, 1, 2].map(() => r1(pedestalLsbs + offset + gaussian(rnd) * 0.35)) as [number, number, number];

    // Frame-to-frame change of the dark mean: must be small for a stable black level.
    let prev = 0;
    let drift = 0;
    for (let i = 0; i < CAPTURE_LIMITS.darkFrames; i++) {
      const mean = gaussian(rnd) * 0.16;
      if (i > 0) drift = Math.max(drift, Math.abs(mean - prev));
      prev = mean;
    }
    const noiseFloorLsbs = r2(1.2 + this.phone.darkNoise * fullScaleLsbs * 25);
    const noiseFloorPct = r2((noiseFloorLsbs / fullScaleLsbs) * 100);
    const ok = drift <= CAPTURE_LIMITS.darkLevelDriftLsbs && noiseFloorPct <= CAPTURE_LIMITS.noiseFloorPct;
    return {
      frames: CAPTURE_LIMITS.darkFrames,
      fullScaleLsbs,
      pedestalLsbs,
      blackLevelLsbs,
      frameDriftLsbs: r2(drift),
      noiseFloorLsbs,
      noiseFloorPct,
      ok,
    };
  }

  /** Look for periodic modulation in short exposures and compute what survives the measurement exposure. */
  analyzeFlicker(exposureMs: number = CAPTURE_LIMITS.flickerExposureMs): FlickerResult {
    const detected = this.conditions.pwm;
    const hz = detected ? 240 : 0;
    const modulationPct = detected ? 38.2 : 0;
    const base = {
      detected,
      hz,
      modulationPct,
      exposureMs,
      limitPct: CAPTURE_LIMITS.flickerResidualPct,
    };
    if (!detected) {
      return { ...base, residualPct: 0, ok: true, band: [] };
    }
    const cycles = (hz * exposureMs) / 1000;
    const averaging = Math.abs(Math.sin(Math.PI * cycles) / (Math.PI * cycles));
    // Unsynchronised PWM: part of the modulation survives every exposure.
    const residualPct = r2(modulationPct * Math.min(1, averaging + 0.035));
    const band = Array.from({ length: 48 }, (_, i) => Math.sin((2 * Math.PI * i) / 16));
    return { ...base, residualPct, ok: residualPct <= CAPTURE_LIMITS.flickerResidualPct, band };
  }

  /** Sweep exposure on a constant patch and check that signal / exposure stays flat. */
  linearitySweep(): LinearityResult {
    const exposures = [8, 12, 20, 30, 45, 60, 80, 100];
    const bend = this.conditions.nonlinear ? 0.032 : this.phone.noiseRel * 11;
    const rnd = seededRandom(this.seed ^ 0x11ce);
    const xs = exposures.map((t) => t / 100);
    const points: LinearityPoint[] = exposures.map((t, i) => {
      const x = xs[i];
      const jitter = this.phone.noiseRel * 0.08 * (rnd() - 0.5);
      return { exposureMs: t, signal: x * (1 + bend * (x - 0.5)) + jitter };
    });
    let sxy = 0;
    let sxx = 0;
    points.forEach((p, i) => {
      sxy += xs[i] * p.signal;
      sxx += xs[i] * xs[i];
    });
    const slope = sxy / sxx;
    let residual = 0;
    points.forEach((p, i) => {
      residual = Math.max(residual, Math.abs(p.signal - slope * xs[i]) / (slope * xs[i]));
    });
    const residualPct = r2(residual * 100);
    return {
      points,
      slopePerMs: slope / 100,
      residualPct,
      limitPct: CAPTURE_LIMITS.linearityPct,
      ok: residualPct <= CAPTURE_LIMITS.linearityPct,
    };
  }

  /** Framing, tilt and room light. On a real phone this comes from the test pattern view and the light sensor. */
  checkPlacement(): PlacementResult {
    const c = this.conditions;
    const centerOffsetPct = c.offCenter ? 31.5 : 2.3;
    const tiltDeg = c.offCenter ? 14.2 : 0.8;
    const coveragePct = c.offCenter ? 56 : 89;
    const ambientLux = c.brightRoom ? 214 : 0.4;
    const darkRoom = ambientLux <= CAPTURE_LIMITS.ambientLux;
    const aligned =
      centerOffsetPct <= CAPTURE_LIMITS.centerOffsetPct && tiltDeg <= CAPTURE_LIMITS.tiltDeg && coveragePct >= CAPTURE_LIMITS.coveragePct;
    return {
      centerOffsetPct,
      tiltDeg,
      coveragePct,
      ambientLux,
      darkRoom,
      aligned,
      ok: darkRoom && aligned,
    };
  }

  private patchTruth(patch: PatternPatch): Vec3 {
    return this.display.truth({ r: patch.r, g: patch.g, b: patch.b });
  }

  /**
   * Capture one patch: several RAW frames, trimmed mean per channel, standard
   * error, white-clip fraction and flags. Exposure is chosen per patch so the
   * brightest channel lands near 0.55 of full scale.
   */
  capturePatch(patch: PatternPatch, opts: { exposureMs?: number; frames?: number } = {}): PatchReading {
    const frames = Math.max(1, opts.frames ?? CAPTURE_LIMITS.framesPerPatch);
    const truth = this.patchTruth(patch);
    const sig100 = rawSignal(this.phone, this.display.preset, truth);
    const exposureMs = opts.exposureMs ?? chooseExposureMs(sig100);
    const rnd = this.rnd;
    const tempFactor = 1 + Math.max(0, this.ambient - 31.4) * 0.025;
    const noiseRel = this.phone.noiseRel * tempFactor;
    const darkNoise = this.phone.darkNoise * tempFactor;

    const samples: Vec3[] = [];
    let whiteClipPct = 0;
    const whiteLevel = 0.985;
    for (let f = 0; f < frames; f++) {
      const frame: Vec3 = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        const s = sig100[c] * (exposureMs / 100);
        const sigma = noiseRel * Math.sqrt(s * 0.5 + 0.0002);
        frame[c] = s + sigma * gaussian(rnd) + darkNoise * gaussian(rnd);
        if (sigma > 1e-9) {
          const frac = 1 - normalCdf((whiteLevel - s) / sigma);
          whiteClipPct = Math.max(whiteClipPct, frac * 100);
        } else if (s >= whiteLevel) {
          whiteClipPct = 100;
        }
      }
      samples.push(frame);
    }

    const mean: Vec3 = [0, 0, 0];
    let stdErrorPct = 0;
    for (let c = 0; c < 3; c++) {
      const col = samples.map((s) => s[c]);
      const m = trimmedMean(col);
      mean[c] = Math.max(m, 0); // negative noise stays in the samples; only the report is clamped at zero
      if (frames > 1) {
        const raw = col.reduce((a, b) => a + b, 0) / frames;
        const variance = col.reduce((a, b) => a + (b - raw) * (b - raw), 0) / (frames - 1);
        const se = Math.sqrt(variance / frames);
        stdErrorPct = Math.max(stdErrorPct, (se / Math.max(m, 0.002)) * 100);
      }
    }

    this.ambient += 0.012 + frames * 0.0015;

    const flags: string[] = [];
    const peak = Math.max(mean[0], mean[1], mean[2]);
    if (peak < 0.005) flags.push('near-floor');
    if (whiteClipPct > CAPTURE_LIMITS.whiteClipPct) flags.push('clipped');
    if (stdErrorPct > 1) flags.push('noisy');
    const accepted = !flags.includes('clipped');

    const reading: PatchReading = {
      patchId: patch.id,
      label: patch.label,
      frames,
      exposureMs,
      mean: [r2(mean[0] * 10000) / 10000, r2(mean[1] * 10000) / 10000, r2(mean[2] * 10000) / 10000],
      stdErrorPct: r2(stdErrorPct),
      whiteClipPct: r2(whiteClipPct),
      flags,
      temperatureC: this.temperatureC,
      accepted,
    };
    if (!accepted) reading.rejectReason = `${r2(whiteClipPct)}% of pixels are near the white level. Shorten the exposure.`;
    return reading;
  }
}

/* ------------------------------------------------------------------ */
/* Preflight                                                            */
/* ------------------------------------------------------------------ */

export function runPreflight(camera: VirtualRawCamera, now: Date = new Date()): PreflightReport {
  const checks: PreflightCheck[] = [];

  /* 1. Capability -------------------------------------------------- */
  const caps = camera.capabilityReport();
  const capOk = caps.rawSupported && caps.manualSensor;
  if (capOk) {
    checks.push({
      id: 'capability',
      title: 'Device capability',
      status: 'pass',
      summary: `RAW_SENSOR · MANUAL_SENSOR · level ${caps.hardwareLevel} · ${caps.rawBitDepth}-bit ${caps.cfa}`,
      data: caps,
    });
  } else {
    checks.push({
      id: 'capability',
      title: 'Device capability',
      status: 'fail',
      summary: 'This camera cannot capture RAW with manual control.',
      cause: 'The camera does not offer RAW_SENSOR and MANUAL_SENSOR. A JPEG or YUV reading cannot be calibrated.',
      action: 'Use the main camera of a phone with RAW and MANUAL_SENSOR, or connect a hardware colorimeter.',
      data: caps,
    });
  }

  /* 2. Settings read-back ------------------------------------------- */
  const req = camera.requestedSettings();
  const rb = camera.readback(req);
  if (rb.ok) {
    checks.push({
      id: 'readback',
      title: 'Settings read-back',
      status: 'pass',
      summary: `All ${rb.rows.length} requested settings came back unchanged.`,
      data: rb,
    });
  } else {
    const bad = rb.rows.filter((r) => !r.ok);
    checks.push({
      id: 'readback',
      title: 'Settings read-back',
      status: 'fail',
      summary: `${bad.length} setting${bad.length === 1 ? '' : 's'} differ from the request.`,
      cause: bad.map((b) => `${b.label}: requested ${b.requested}, camera applied ${b.applied}.`).join(' '),
      action: 'Close other apps that use the camera, then run preflight again.',
      data: rb,
    });
  }

  /* 3. Dark frames --------------------------------------------------- */
  const dark = camera.darkFrames();
  if (dark.ok) {
    checks.push({
      id: 'dark',
      title: 'Dark frames',
      status: 'pass',
      summary: `Black level ${dark.blackLevelLsbs[1]} LSB · noise floor ${dark.noiseFloorLsbs} LSB (${dark.noiseFloorPct}%)`,
      data: dark,
    });
  } else {
    checks.push({
      id: 'dark',
      title: 'Dark frames',
      status: 'fail',
      summary: `Noise floor ${dark.noiseFloorLsbs} LSB (${dark.noiseFloorPct}%), drift ${dark.frameDriftLsbs} LSB.`,
      cause: 'The dark signal is not stable. Heat or a sensor fault raises the noise floor.',
      action: 'Let the phone cool, close the lens completely, then run preflight again.',
      data: dark,
    });
  }

  /* 4. Flicker -------------------------------------------------------- */
  const fl = camera.analyzeFlicker();
  if (fl.ok) {
    checks.push({
      id: 'flicker',
      title: 'Flicker analysis',
      status: 'pass',
      summary: 'No periodic modulation above the 0.5% limit.',
      data: fl,
    });
  } else {
    checks.push({
      id: 'flicker',
      title: 'Flicker analysis',
      status: 'fail',
      summary: `${fl.hz} Hz PWM at ${fl.modulationPct.toFixed(1)}% depth · ${fl.residualPct}% left after exposure.`,
      cause: 'Backlight modulation does not average out at the chosen exposure.',
      action: 'Turn off backlight strobing, VRR and dynamic contrast, then retake the check.',
      data: fl,
    });
  }

  /* 5. Linearity ------------------------------------------------------ */
  const lin = camera.linearitySweep();
  if (lin.ok) {
    checks.push({
      id: 'linearity',
      title: 'Linearity sweep',
      status: 'pass',
      summary: `Exposure 8–100 ms · worst deviation ${lin.residualPct}% (limit 0.5%)`,
      data: lin,
    });
  } else {
    checks.push({
      id: 'linearity',
      title: 'Linearity sweep',
      status: 'fail',
      summary: `Worst deviation ${lin.residualPct}% over the exposure sweep.`,
      cause: `The camera response is not linear: ${lin.residualPct}% deviation (limit 0.5%).`,
      action: 'Use the base ISO and a fixed exposure. If it still fails, this sensor is not suitable for measurement.',
      data: lin,
    });
  }

  /* 6. Placement ------------------------------------------------------ */
  const pl = camera.checkPlacement();
  if (pl.ok) {
    checks.push({
      id: 'placement',
      title: 'Placement and light',
      status: 'pass',
      summary: `Centered · tilt ${pl.tiltDeg}° · coverage ${pl.coveragePct}% · room dark`,
      data: pl,
    });
  } else {
    const causes: string[] = [];
    const actions: string[] = [];
    if (!pl.aligned) {
      causes.push(`The test window is ${pl.centerOffsetPct}% off center, coverage ${pl.coveragePct}%, tilt ${pl.tiltDeg}°.`);
      actions.push('Move the phone so the test window sits inside the guide, lens level and close to the screen.');
    }
    if (!pl.darkRoom) {
      causes.push(`Ambient light is ${pl.ambientLux} lux (limit ${CAPTURE_LIMITS.ambientLux} lux).`);
      actions.push('Dim the room and close the curtains. A matte hood blocks stray light.');
    }
    checks.push({
      id: 'placement',
      title: 'Placement and light',
      status: 'fail',
      summary: !pl.aligned && !pl.darkRoom ? 'Framing and room light are out of limits.' : !pl.aligned ? 'The phone is not over the center of the window.' : 'The room is too bright.',
      cause: causes.join(' '),
      action: actions.join(' '),
      data: pl,
    });
  }

  return { at: now.toISOString(), phoneId: camera.phone.id, checks, ok: checks.every((c) => c.status === 'pass') };
}

/* ------------------------------------------------------------------ */
/* Convenience                                                          */
/* ------------------------------------------------------------------ */

export function cameraFor(phoneId: string, conditions: SimConditions, seed?: number): VirtualRawCamera {
  const phone = findPhone(phoneId) ?? VIRTUAL_PHONES[0];
  return new VirtualRawCamera(phone, conditions, seed);
}
