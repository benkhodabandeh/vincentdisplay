/**
 * Calibration targets, primaries and patch sets (blueprint section 7 and 8).
 */
import { D65, DCI_WHITE, type Primaries, type XY } from './color';

export type ToneCurveKind = 'srgb' | 'gamma' | 'bt1886' | 'pq' | 'hlg';

export interface TargetSpec {
  id: string;
  name: string;
  group: 'SDR' | 'HDR';
  white: XY;
  whiteName: string;
  primaries: { red: XY; green: XY; blue: XY };
  curve: ToneCurveKind;
  gamma: number;
  /** Default white luminance in cd/m². */
  luminance: number;
  /** Allowed/default luminance range shown in the UI. */
  luminanceHint: string;
  description: string;
  /** Whether ΔE ITP is used instead of CIEDE2000. */
  hdr: boolean;
}

export const PRIMARY_SETS = {
  rec709: {
    red: { x: 0.64, y: 0.33 },
    green: { x: 0.3, y: 0.6 },
    blue: { x: 0.15, y: 0.06 },
  },
  p3: {
    red: { x: 0.68, y: 0.32 },
    green: { x: 0.265, y: 0.69 },
    blue: { x: 0.15, y: 0.06 },
  },
  adobe: {
    red: { x: 0.64, y: 0.33 },
    green: { x: 0.21, y: 0.71 },
    blue: { x: 0.15, y: 0.06 },
  },
  rec2020: {
    red: { x: 0.708, y: 0.292 },
    green: { x: 0.17, y: 0.797 },
    blue: { x: 0.131, y: 0.046 },
  },
} as const;

export const TARGETS: TargetSpec[] = [
  {
    id: 'srgb',
    name: 'sRGB',
    group: 'SDR',
    white: D65,
    whiteName: 'D65',
    primaries: PRIMARY_SETS.rec709,
    curve: 'srgb',
    gamma: 2.2,
    luminance: 100,
    luminanceHint: '80–120 cd/m²',
    description: 'Web, desktop and everyday content. Piecewise sRGB tone curve.',
    hdr: false,
  },
  {
    id: 'rec709',
    name: 'Rec.709 video',
    group: 'SDR',
    white: D65,
    whiteName: 'D65',
    primaries: PRIMARY_SETS.rec709,
    curve: 'bt1886',
    gamma: 2.4,
    luminance: 100,
    luminanceHint: '100 cd/m²',
    description: 'HD broadcast and video mastering. BT.1886 tone curve.',
    hdr: false,
  },
  {
    id: 'display-p3',
    name: 'Display P3',
    group: 'SDR',
    white: D65,
    whiteName: 'D65',
    primaries: PRIMARY_SETS.p3,
    curve: 'srgb',
    gamma: 2.2,
    luminance: 100,
    luminanceHint: '80–120 cd/m²',
    description: 'Wide-gamut content for Apple displays and modern phones.',
    hdr: false,
  },
  {
    id: 'p3-d65',
    name: 'P3-D65 video',
    group: 'SDR',
    white: D65,
    whiteName: 'D65',
    primaries: PRIMARY_SETS.p3,
    curve: 'gamma',
    gamma: 2.4,
    luminance: 100,
    luminanceHint: '100 cd/m²',
    description: 'Wide-gamut video grading. Gamma 2.4 or 2.6.',
    hdr: false,
  },
  {
    id: 'dci-p3',
    name: 'DCI-P3 theatrical',
    group: 'SDR',
    white: DCI_WHITE,
    whiteName: 'DCI',
    primaries: PRIMARY_SETS.p3,
    curve: 'gamma',
    gamma: 2.6,
    luminance: 48,
    luminanceHint: '48 cd/m²',
    description: 'Digital cinema reference. DCI white point and gamma 2.6.',
    hdr: false,
  },
  {
    id: 'adobe-rgb',
    name: 'Adobe RGB',
    group: 'SDR',
    white: D65,
    whiteName: 'D65',
    primaries: PRIMARY_SETS.adobe,
    curve: 'gamma',
    gamma: 2.19921875,
    luminance: 160,
    luminanceHint: '160 cd/m²',
    description: 'Print and photography workflows with cyan-green gamut.',
    hdr: false,
  },
  {
    id: 'rec2020-sdr',
    name: 'Rec.2020 SDR',
    group: 'SDR',
    white: D65,
    whiteName: 'D65',
    primaries: PRIMARY_SETS.rec2020,
    curve: 'bt1886',
    gamma: 2.4,
    luminance: 100,
    luminanceHint: '100 cd/m²',
    description: 'Ultra-wide gamut container for SDR Rec.2020 material.',
    hdr: false,
  },
  {
    id: 'hdr10',
    name: 'HDR10',
    group: 'HDR',
    white: D65,
    whiteName: 'D65',
    primaries: PRIMARY_SETS.rec2020,
    curve: 'pq',
    gamma: 2.4,
    luminance: 600,
    luminanceHint: 'measured peak',
    description: 'PQ (ST 2084) absolute luminance in a Rec.2020 container.',
    hdr: true,
  },
  {
    id: 'hlg',
    name: 'HLG',
    group: 'HDR',
    white: D65,
    whiteName: 'D65',
    primaries: PRIMARY_SETS.rec2020,
    curve: 'hlg',
    gamma: 2.4,
    luminance: 1000,
    luminanceHint: '1000 cd/m² nominal',
    description: 'Hybrid Log-Gamma broadcast HDR (BT.2100).',
    hdr: true,
  },
];

export function targetPrimaries(t: TargetSpec): Primaries {
  return { ...t.primaries, white: t.white };
}

/* ------------------------------------------------------------------ */
/* Patch sets                                                           */
/* ------------------------------------------------------------------ */

export interface Patch {
  id: number;
  r: number;
  g: number;
  b: number;
  label: string;
  role: 'gray' | 'ramp' | 'color' | 'white' | 'black' | 'primary' | 'verify';
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** Gray patches: white, black and evenly spaced grays. */
export function grayPatchSet(count = 21): Patch[] {
  const out: Patch[] = [];
  out.push({ id: 0, r: 1, g: 1, b: 1, label: 'White', role: 'white' });
  for (let i = 1; i < count - 1; i++) {
    const v = round(i / (count - 1));
    out.push({ id: out.length, r: v, g: v, b: v, label: `Gray ${Math.round(v * 100)}%`, role: 'gray' });
  }
  out.push({ id: out.length, r: 0, g: 0, b: 0, label: 'Black', role: 'black' });
  return out;
}

/** Per-channel ramps (plus black) for curve and matrix fitting. */
export function rampPatchSet(levels = 17): Patch[] {
  const out: Patch[] = [];
  out.push({ id: 0, r: 0, g: 0, b: 0, label: 'Black', role: 'black' });
  const channels: Array<['r' | 'g' | 'b', string]> = [
    ['r', 'R'],
    ['g', 'G'],
    ['b', 'B'],
  ];
  for (const [ch, name] of channels) {
    for (let i = 1; i < levels; i++) {
      const v = round(i / (levels - 1));
      const p: Patch = { id: out.length, r: 0, g: 0, b: 0, label: `${name} ${Math.round(v * 100)}%`, role: 'ramp' };
      p[ch] = v;
      out.push(p);
    }
  }
  return out;
}

/** Native primaries + secondaries. */
export function primaryPatchSet(): Patch[] {
  const defs: Array<[number, number, number, string]> = [
    [1, 0, 0, 'Red'],
    [0, 1, 0, 'Green'],
    [0, 0, 1, 'Blue'],
    [0, 1, 1, 'Cyan'],
    [1, 0, 1, 'Magenta'],
    [1, 1, 0, 'Yellow'],
  ];
  return defs.map(([r, g, b, label], id) => ({ id, r, g, b, label, role: 'primary' as const }));
}

/** Deterministic pseudo-random generator (mulberry32) so every run is reproducible. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Independent mixed color patches for verification.
 * Generated from a fixed seed, never taken from the fit set.
 */
export function verifyPatchSet(count = 36, seed = 0x56494e43): Patch[] {
  const rnd = seededRandom(seed);
  const out: Patch[] = [];
  out.push({ id: 0, r: 0.5, g: 0.5, b: 0.5, label: 'Mid gray', role: 'gray' });
  out.push({ id: 1, r: 0.25, g: 0.25, b: 0.25, label: 'Dark gray', role: 'gray' });
  out.push({ id: 2, r: 0.75, g: 0.75, b: 0.75, label: 'Light gray', role: 'gray' });
  const palette: Array<[number, number, number, string]> = [
    [0.9, 0.2, 0.2, 'Warm red'],
    [0.2, 0.8, 0.3, 'Leaf green'],
    [0.2, 0.4, 0.9, 'Sky blue'],
    [0.85, 0.65, 0.2, 'Amber'],
    [0.25, 0.75, 0.8, 'Teal'],
    [0.8, 0.3, 0.85, 'Violet'],
    [0.65, 0.85, 0.35, 'Lime'],
    [0.9, 0.7, 0.65, 'Skin light'],
    [0.55, 0.35, 0.28, 'Skin deep'],
    [0.35, 0.28, 0.65, 'Indigo'],
    [0.95, 0.85, 0.1, 'Sunflower'],
    [0.1, 0.45, 0.35, 'Pine'],
  ];
  for (const [r, g, b, label] of palette) {
    out.push({ id: out.length, r, g, b, label, role: 'verify' });
  }
  while (out.length < count) {
    const r = round(0.08 + rnd() * 0.88);
    const g = round(0.08 + rnd() * 0.88);
    const b = round(0.08 + rnd() * 0.88);
    out.push({ id: out.length, r, g, b, label: `Mix ${out.length + 1}`, role: 'verify' });
  }
  return out;
}
