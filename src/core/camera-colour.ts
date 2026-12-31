/**
 * Colour measurement from a phone camera's factory calibration matrices.
 *
 * ## What this is
 *
 * A Camera2 device publishes, per reference illuminant, three 3×3 matrices:
 *
 *   colorTransform         CIE XYZ (under that illuminant) → reference sensor colours
 *   calibrationTransform   reference sensor colours → this device's native camera colours
 *   forwardMatrix          white-balanced reference sensor colours → CIE XYZ (D50 adapted)
 *
 * The RAW stream this project measures is native camera colour (AWB off, no
 * colour-correction gains applied), so the chain
 *
 *   XYZ = colorTransform⁻¹ · calibrationTransform⁻¹ · rate
 *
 * maps a channel rate to CIE XYZ **without** white-balancing anything away —
 * which is exactly what a white-point claim needs. (Using forwardMatrix on the
 * measured white would re-reference it to D50 and destroy the very deviation
 * we are trying to measure, so forwardMatrix is used only as a sanity check.)
 *
 * ## What this is not
 *
 * This is a **Level B estimate**, not a reference measurement. The phone is a
 * camera, not a colorimeter:
 *
 *  - camera spectral sensitivities do not match the CIE observer, so saturated
 *    colours are biased (metamerism);
 *  - lens shading is not corrected, so the reading depends on where the patch
 *    sits in the frame;
 *  - the display is measured off-axis and through a lens, and OLED panels shift
 *    with angle;
 *  - ambient light and reflections add to every reading.
 *
 * Every number produced here must therefore be labelled as a camera estimate
 * with its uncertainty, and never as a certified value. The honest internal
 * error bar is `spread`: the disagreement between the two factory calibration
 * sets the camera publishes. With only one set there is no internal cross-check
 * at all and no colour accuracy may be quoted.
 */
import { D65, XYZtoXy, cctFromXy, deltaE2000Xyz, deltaUV, gamutCoverage as gamutCoverageArea, xyToXYZ, type XY } from './color';
import { matDet, matInv, matVec, solveLinear, type Mat3, type Vec3 } from './math';
import { anchorPrimaryXyz, type DisplayAnchor } from './display-anchor';

/** One factory calibration set, exactly as the camera publishes it. */
export interface CameraColourPair {
  /** The camera's own numbering (1 or 2). */
  index: number;
  /** Raw reference-illuminant value (EXIF LightSource style). Opaque: the real white point is derived from the matrix. */
  illuminant: number;
  /** XYZ under the reference illuminant → reference sensor colours. */
  colorTransform: Mat3;
  /** Reference sensor colours → this device's native camera colours. */
  calibrationTransform: Mat3;
  /** White-balanced reference sensor colours → CIE XYZ (D50 adapted). */
  forwardMatrix: Mat3;
}

export interface CameraColourMatrices {
  pairs: CameraColourPair[];
}

/** XYZ of the D50 white point, the white every forwardMatrix is referenced to. */
const D50_XYZ: Vec3 = xyToXYZ({ x: 0.34567, y: 0.3585 }, 1);

/**
 * Read a 3×3 matrix out of untrusted JSON. Rejects anything that is not nine
 * finite numbers, or that cannot be inverted — a singular matrix would turn a
 * measurement into a division by zero later.
 */
function readMatrix(v: unknown): Mat3 | null {
  if (!Array.isArray(v) || v.length !== 9) return null;
  const out: number[] = [];
  for (const e of v) {
    if (typeof e !== 'number' || !Number.isFinite(e)) return null;
    out.push(e);
  }
  const m = out as Mat3;
  const det = matDet(m);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-6) return null;
  return m;
}

/**
 * Parse `capabilities.colourMatrices` from the phone.
 *
 * Returns null — meaning "no colour measurement is possible" — when the
 * structure is missing or malformed, when a matrix is singular, or when a
 * forwardMatrix does not map neutral to D50 (which is the fingerprint of a
 * matrix set in the wrong order or the wrong convention).
 */
export function parseCameraColourMatrices(raw: unknown): CameraColourMatrices | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const pairsRaw = (raw as { pairs?: unknown }).pairs;
  if (!Array.isArray(pairsRaw) || pairsRaw.length < 1 || pairsRaw.length > 2) return null;

  const pairs: CameraColourPair[] = [];
  for (const p of pairsRaw) {
    if (typeof p !== 'object' || p === null) return null;
    const r = p as Record<string, unknown>;
    const index = typeof r.index === 'number' && Number.isInteger(r.index) ? r.index : pairs.length + 1;
    const illuminant = typeof r.illuminant === 'number' && Number.isFinite(r.illuminant) ? r.illuminant : -1;
    const colorTransform = readMatrix(r.colorTransform);
    const calibrationTransform = readMatrix(r.calibrationTransform);
    const forwardMatrix = readMatrix(r.forwardMatrix);
    if (!colorTransform || !calibrationTransform || !forwardMatrix) return null;

    // forwardMatrix maps the neutral camera colour (1,1,1) to D50. Row sums are
    // that mapping; if they are not D50 the arrays are transposed, reordered or
    // from a different convention, and any XYZ derived from them would be wrong.
    const neutral: Vec3 = [1, 1, 1];
    const mapped = matVec(forwardMatrix, neutral);
    const off = Math.max(
      Math.abs(mapped[0] - D50_XYZ[0]),
      Math.abs(mapped[1] - D50_XYZ[1]),
      Math.abs(mapped[2] - D50_XYZ[2]),
    );
    if (!(off < 0.01)) return null;

    pairs.push({ index, illuminant, colorTransform, calibrationTransform, forwardMatrix });
  }
  return { pairs };
}

/**
 * The reference illuminant a calibration set was made under, read off the
 * matrix itself rather than the camera's label: colorTransform maps the
 * illuminant's own XYZ to the neutral camera colour (1,1,1), so inverting that
 * neutral recovers the illuminant.
 */
export function pairIlluminant(pair: CameraColourPair): { xyz: Vec3; xy: XY } {
  const xyz = matVec(matInv(pair.colorTransform), [1, 1, 1]);
  return { xyz, xy: XYZtoXy(xyz) };
}

/**
 * Convert a channel rate (any positive scale — exposure and ISO cancel in the
 * chromaticity) to CIE XYZ with one factory calibration set.
 */
export function cameraRateToXyz(pair: CameraColourPair, rate: Vec3): Vec3 {
  const reference = matVec(matInv(pair.calibrationTransform), rate);
  return matVec(matInv(pair.colorTransform), reference);
}

export interface CameraColourReading {
  /** The camera's own numbering (1 or 2). */
  index: number;
  /** Raw reference-illuminant value reported by the camera. */
  illuminant: number;
  /** White point of this calibration set, derived from its colorTransform. */
  illuminantXy: XY;
  xyz: Vec3;
  xy: XY;
}

export interface CameraColourEstimate {
  /** Mean of the per-pair XYZ values; they share a scale, so the mean is meaningful. */
  xyz: Vec3;
  xy: XY;
  /** McCamy CCT of `xy`. Quote with the `spread`, not on its own. */
  cct: number;
  /** Distance from D65 in CIE 1976 UCS (u′v′). */
  deltaUVFromD65: number;
  perPair: CameraColourReading[];
  /**
   * Largest xy disagreement between the calibration sets, in xy units. This is
   * the camera's own estimate of its colour error. Null when only one set
   * exists, in which case no colour accuracy may be quoted at all.
   */
  spread: number | null;
}

/** A channel rate is usable when it is three finite, non-negative values with some light in it. */
function validRate(rate: unknown): rate is Vec3 {
  if (!Array.isArray(rate) || rate.length !== 3) return false;
  let lit = 0;
  for (const c of rate) {
    if (typeof c !== 'number' || !Number.isFinite(c) || c < 0) return false;
    lit += c;
  }
  return lit > 0;
}

/**
 * Estimate the colour of one patch from its channel rate.
 *
 * Returns null when the matrices are unusable or the rate carries no light —
 * callers must treat null as "no colour measurement", not as a default.
 */
export function estimateCameraColour(
  matrices: CameraColourMatrices | null,
  rate: Vec3,
): CameraColourEstimate | null {
  if (!matrices || matrices.pairs.length < 1) return null;
  if (!validRate(rate)) return null;

  const perPair: CameraColourReading[] = [];
  for (const pair of matrices.pairs) {
    const { xy: illuminantXy } = pairIlluminant(pair);
    const xyz = cameraRateToXyz(pair, rate);
    if (!xyz.every((c) => Number.isFinite(c)) || xyz[0] + xyz[1] + xyz[2] <= 0) continue;
    perPair.push({
      index: pair.index,
      illuminant: pair.illuminant,
      illuminantXy,
      xyz,
      xy: XYZtoXy(xyz),
    });
  }
  if (perPair.length === 0) return null;

  const xyz: Vec3 = [
    perPair.reduce((s, p) => s + p.xyz[0], 0) / perPair.length,
    perPair.reduce((s, p) => s + p.xyz[1], 0) / perPair.length,
    perPair.reduce((s, p) => s + p.xyz[2], 0) / perPair.length,
  ];
  const xy = XYZtoXy(xyz);

  let spread: number | null = null;
  if (perPair.length > 1) {
    spread = 0;
    for (let i = 0; i < perPair.length; i++) {
      for (let j = i + 1; j < perPair.length; j++) {
        spread = Math.max(spread, Math.hypot(perPair[i].xy.x - perPair[j].xy.x, perPair[i].xy.y - perPair[j].xy.y));
      }
    }
  }

  return {
    xyz,
    xy,
    cct: cctFromXy(xy),
    deltaUVFromD65: deltaUV(xy, D65),
    perPair,
    spread,
  };
}

/* ================================================================== */
/* Anchor-constrained empirical colour measurement (Level B estimate)  */
/* ================================================================== */

/**
 * The role a measured patch plays in the colour model. `gray` patches share
 * the white chromaticity; secondaries are additive mixtures of two primaries.
 */
export type ColourRole =
  | 'white'
  | 'red'
  | 'green'
  | 'blue'
  | 'yellow'
  | 'cyan'
  | 'magenta'
  | 'gray';

export interface ColourSample {
  label: string;
  role: ColourRole;
  signal: [number, number, number];
  /** Black-subtracted channel mean divided by exposure (linear camera rate). */
  rate: Vec3;
  exposureMs: number;
  stdErrorPct: number;
  flags: string[];
  pass: number;
}

/**
 * Least-squares 3×3 map from camera rate to XYZ.
 *
 * The display has three fixed emitters and the camera has three channels, so
 * for colours on that display the relationship is linear; four anchor patches
 * (R/G/B/W) over-determine it and average down noise. Solved via the normal
 * equations (the system is tiny and well conditioned).
 */
export function fitRateToXyz(samples: Array<{ rate: Vec3; xyz: Vec3 }>): Mat3 {
  const ata: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const atb: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const s of samples) {
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        ata[i][j] += s.rate[i] * s.rate[j];
        atb[i][j] += s.rate[i] * s.xyz[j];
      }
    }
  }
  // B = A Mᵀ, so AᵀA Mᵀ = AᵀB. Solve one column at a time; X = Mᵀ.
  const mt: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let col = 0; col < 3; col++) {
    const x = solveLinear(ata, [atb[0][col], atb[1][col], atb[2][col]]);
    for (let i = 0; i < 3; i++) mt[i][col] = x[i];
  }
  return [
    mt[0][0], mt[1][0], mt[2][0],
    mt[0][1], mt[1][1], mt[2][1],
    mt[0][2], mt[1][2], mt[2][2],
  ];
}

/**
 * Rough conditioning of a 3×3 matrix: ratio of largest to smallest pivot
 * encountered during Gaussian elimination with partial pivoting. A small
 * number (the Pixel data gives ~2.2) means the primaries are well separated;
 * a large number means noise is amplified.
 */
export function pivotRatio3(m: Mat3): number {
  const a = m.map((v) => Math.abs(v) < 1e-12 ? 1e-12 : v) as number[];
  const pivots: number[] = [];
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(a[r * 3 + col]) > Math.abs(a[piv * 3 + col])) piv = r;
    }
    for (let k = 0; k < 3; k++) {
      const tmp = a[col * 3 + k];
      a[col * 3 + k] = a[piv * 3 + k];
      a[piv * 3 + k] = tmp;
    }
    const p = a[col * 3 + col];
    pivots.push(Math.abs(p));
    for (let r = col + 1; r < 3; r++) {
      const f = a[r * 3 + col] / p;
      for (let k = col; k < 3; k++) a[r * 3 + k] -= f * a[col * 3 + k];
    }
  }
  const hi = Math.max(...pivots);
  const lo = Math.min(...pivots);
  return lo > 1e-12 ? hi / lo : Infinity;
}

export interface ColourPatchReport {
  label: string;
  role: ColourRole;
  signal: [number, number, number];
  xy: XY;
  xyz: Vec3;
  /** Measured Y relative to anchor white (white ≈ 1). */
  relativeY: number;
  cct: number | null;
  /** Full ΔE2000 against the additive anchor prediction (null for grays, whose luminance is tone-curve territory). */
  deltaE: number | null;
  /** Chromaticity-only ΔE2000 (both colours lifted to Y = 1). */
  chromaDeltaE: number | null;
  /** Chroma ΔE between this pass and the repeat pass. */
  repeatChromaDeltaE: number | null;
  exposureMs: number;
  stdErrorPct: number;
  flags: string[];
}

export interface ColourReport {
  schema: 'vincent.colour/1';
  createdAt: string;
  level: 'B-estimate';
  /** False when validation failed: numbers are still shown but must not be presented as a trustworthy result. */
  trusted: boolean;
  trustReasons: string[];
  anchor: {
    sourceLabel: string;
    nominal: boolean;
    whiteLuminanceNits: number | null;
  };
  white: {
    xy: XY;
    cct: number;
    deltaUVFromD65: number;
    chromaDeltaEFromAnchor: number;
    repeatChromaDeltaE: number | null;
    luminanceNits: number | null;
  };
  primaries: Array<{
    channel: 'red' | 'green' | 'blue';
    xy: XY;
    anchorXy: XY;
    chromaDeltaE: number;
    repeatChromaDeltaE: number | null;
  }>;
  gamutCoverage: Record<string, number>;
  grays: Array<{ label: string; xy: XY; chromaDeltaE: number; relativeY: number }>;
  validation: {
    heldOutCount: number;
    medianChromaDE: number;
    maxChromaDE: number;
    medianRepeatChromaDE: number;
    matrixPivotRatio: number;
  };
  uncertainty: {
    repeatabilityChromaDE: number;
    heldOutMedianChromaDE: number;
    notes: string[];
  };
  patches: ColourPatchReport[];
  matrix: Mat3;
  factoryCrossCheck: {
    available: boolean;
    agrees: boolean;
    unanchoredWhiteXy: XY | null;
    spread: number | null;
    distanceToAnchor: number | null;
  } | null;
  warnings: string[];
}

/** Gates for presenting a colour result as trustworthy. Tuned on the Pixel 7a + ATNA60YV02 validation. */
export const COLOUR_GATES = {
  maxPivotRatio: 60,
  minHeldOut: 4,
  maxMedianChromaDE: 5,
  maxMaxChromaDE: 12,
  maxMedianRepeatDE: 2,
  /** Factory-matrix white is considered consistent with the anchor within this xy distance. */
  factoryAgreeXy: 0.02,
} as const;

function chromaDE(a: XY, b: XY): number {
  return deltaE2000Xyz(xyToXYZ(a, 1), xyToXYZ(b, 1));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

/** Reference XYZ (white-normalized) for a patch role under the additive anchor model. */
function referenceXyzForRole(role: ColourRole, anchorXyz: ReturnType<typeof anchorPrimaryXyz>): Vec3 | null {
  switch (role) {
    case 'white':
      return anchorXyz.white;
    case 'red':
      return anchorXyz.red;
    case 'green':
      return anchorXyz.green;
    case 'blue':
      return anchorXyz.blue;
    case 'yellow':
      return [
        anchorXyz.red[0] + anchorXyz.green[0],
        anchorXyz.red[1] + anchorXyz.green[1],
        anchorXyz.red[2] + anchorXyz.green[2],
      ];
    case 'cyan':
      return [
        anchorXyz.green[0] + anchorXyz.blue[0],
        anchorXyz.green[1] + anchorXyz.blue[1],
        anchorXyz.green[2] + anchorXyz.blue[2],
      ];
    case 'magenta':
      return [
        anchorXyz.red[0] + anchorXyz.blue[0],
        anchorXyz.red[1] + anchorXyz.blue[1],
        anchorXyz.red[2] + anchorXyz.blue[2],
      ];
    case 'gray':
      // Chromaticity reference only; luminance is the tone curve's job.
      return anchorXyz.white;
  }
}

export interface BuildColourReportInput {
  anchor: DisplayAnchor;
  /** First-pass samples (the fit and report use these). */
  samples: ColourSample[];
  /** Optional repeat pass, matched by label, for repeatability. */
  repeatSamples?: ColourSample[];
  /** Camera factory matrices, used only as a labelled cross-check. */
  factoryMatrices?: CameraColourMatrices | null;
}

/**
 * Fit the anchored camera matrix and build the full colour report.
 *
 * The report is always returned when the four anchor patches exist; `trusted`
 * is false when the validation gates fail, and the UI must then present the
 * numbers as an unvalidated estimate rather than a result.
 */
export function buildColourReport(input: BuildColourReportInput): ColourReport {
  const { anchor } = input;
  const warnings = [...anchor.warnings];
  const anchorXyz = anchorPrimaryXyz(anchor);

  const byRole = new Map<ColourRole, ColourSample>();
  for (const s of input.samples) {
    if (!byRole.has(s.role)) byRole.set(s.role, s);
  }
  const whiteS = byRole.get('white');
  const redS = byRole.get('red');
  const greenS = byRole.get('green');
  const blueS = byRole.get('blue');

  const trustReasons: string[] = [];
  const missing = (['white', 'red', 'green', 'blue'] as ColourRole[]).filter((r) => !byRole.has(r));
  if (missing.length) trustReasons.push(`Missing anchor patches: ${missing.join(', ')}.`);

  // Fit on every anchor patch that exists (R/G/B/W).
  const fitSamples: Array<{ rate: Vec3; xyz: Vec3 }> = [];
  for (const role of ['red', 'green', 'blue', 'white'] as ColourRole[]) {
    const s = byRole.get(role);
    if (!s) continue;
    const ref = referenceXyzForRole(role, anchorXyz);
    if (ref) fitSamples.push({ rate: s.rate, xyz: ref });
  }
  const matrix = fitRateToXyz(fitSamples);

  // Conditioning from the three primary rates (the actual colour basis).
  const primaryRateMatrix: Mat3 = redS && greenS && blueS
    ? [
        redS.rate[0], greenS.rate[0], blueS.rate[0],
        redS.rate[1], greenS.rate[1], blueS.rate[1],
        redS.rate[2], greenS.rate[2], blueS.rate[2],
      ]
    : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const pivot = pivotRatio3(primaryRateMatrix);
  if (pivot > COLOUR_GATES.maxPivotRatio) {
    trustReasons.push(`The primary colour channels are poorly separated (condition ${pivot.toFixed(0)} > ${COLOUR_GATES.maxPivotRatio}); noise would be amplified.`);
  }

  const repeatByLabel = new Map<string, ColourSample>();
  for (const s of input.repeatSamples ?? []) repeatByLabel.set(s.label, s);

  const patches: ColourPatchReport[] = input.samples.map((s) => {
    const xyz = matVec(matrix, s.rate);
    const xy = XYZtoXy(xyz);
    const ref = referenceXyzForRole(s.role, anchorXyz);
    const isGray = s.role === 'gray';
    const chroma = ref ? chromaDE(xy, XYZtoXy(ref)) : null;
    const fullDE = ref && !isGray ? deltaE2000Xyz(xyz, ref) : null;
    const rep = repeatByLabel.get(s.label);
    let repeatDE: number | null = null;
    if (rep) {
      const xy2 = XYZtoXy(matVec(matrix, rep.rate));
      repeatDE = chromaDE(xy, xy2);
    }
    return {
      label: s.label,
      role: s.role,
      signal: s.signal,
      xy,
      xyz,
      relativeY: xyz[1],
      cct: s.role === 'white' || s.role === 'gray' ? cctFromXy(xy) : null,
      deltaE: fullDE,
      chromaDeltaE: chroma,
      repeatChromaDeltaE: repeatDE,
      exposureMs: s.exposureMs,
      stdErrorPct: s.stdErrorPct,
      flags: s.flags,
    };
  });

  const whitePatch = patches.find((p) => p.role === 'white')!;
  const whiteXy = whitePatch.xy;
  const whiteRepeat = whitePatch.repeatChromaDeltaE;
  const whiteLuminanceNits = anchor.whiteLuminanceNits != null
    ? Math.max(0, whitePatch.relativeY) * anchor.whiteLuminanceNits
    : null;

  const primaryReport = (['red', 'green', 'blue'] as const).map((channel) => {
    const p = patches.find((x) => x.role === channel)!;
    const anchorXy = anchor.primaries[channel];
    return {
      channel,
      xy: p.xy,
      anchorXy,
      chromaDeltaE: chromaDE(p.xy, anchorXy),
      repeatChromaDeltaE: p.repeatChromaDeltaE,
    };
  });

  const measuredTri: XY[] = [
    patches.find((p) => p.role === 'red')!.xy,
    patches.find((p) => p.role === 'green')!.xy,
    patches.find((p) => p.role === 'blue')!.xy,
  ];
  const gamutCoverage: Record<string, number> = {};
  const standards: Record<string, [XY, XY, XY]> = {
    sRGB: [
      { x: 0.64, y: 0.33 },
      { x: 0.3, y: 0.6 },
      { x: 0.15, y: 0.06 },
    ],
    'DCI-P3': [
      { x: 0.68, y: 0.32 },
      { x: 0.265, y: 0.69 },
      { x: 0.15, y: 0.06 },
    ],
    Rec2020: [
      { x: 0.708, y: 0.292 },
      { x: 0.17, y: 0.797 },
      { x: 0.131, y: 0.046 },
    ],
  };
  for (const [name, tri] of Object.entries(standards)) {
    gamutCoverage[name] = gamutCoverageArea(measuredTri, tri);
  }

  const grays = patches
    .filter((p) => p.role === 'gray')
    .map((p) => ({ label: p.label, xy: p.xy, chromaDeltaE: p.chromaDeltaE ?? 0, relativeY: p.relativeY }));

  // Held-out validation: secondaries + grays were NOT used in the fit.
  const heldOut = patches.filter((p) => p.role === 'gray' || p.role === 'yellow' || p.role === 'cyan' || p.role === 'magenta');
  const heldOutDE = heldOut.map((p) => p.chromaDeltaE ?? 0).filter((v) => Number.isFinite(v));
  const medianHeld = median(heldOutDE);
  const maxHeld = heldOutDE.length ? Math.max(...heldOutDE) : 0;
  const repeatDEs = patches.map((p) => p.repeatChromaDeltaE).filter((v): v is number => v != null);
  const medianRepeat = median(repeatDEs);

  if (heldOut.length < COLOUR_GATES.minHeldOut) {
    trustReasons.push(`Only ${heldOut.length} independent validation patches (need ${COLOUR_GATES.minHeldOut}).`);
  }
  if (medianHeld > COLOUR_GATES.maxMedianChromaDE) {
    trustReasons.push(`Median colour error on independent patches is ΔE₀₀ ${medianHeld.toFixed(1)} (> ${COLOUR_GATES.maxMedianChromaDE}).`);
  }
  if (maxHeld > COLOUR_GATES.maxMaxChromaDE) {
    trustReasons.push(`Worst independent patch is ΔE₀₀ ${maxHeld.toFixed(1)} (> ${COLOUR_GATES.maxMaxChromaDE}).`);
  }
  if (medianRepeat > COLOUR_GATES.maxMedianRepeatDE) {
    trustReasons.push(`Repeatability is poor (median ΔE₀₀ ${medianRepeat.toFixed(2)}).`);
  }

  // Factory matrix cross-check (never used for the numbers above).
  let factoryCrossCheck: ColourReport['factoryCrossCheck'] = null;
  if (input.factoryMatrices && whiteS) {
    const est = estimateCameraColour(input.factoryMatrices, whiteS.rate);
    if (est) {
      const distance = Math.hypot(est.xy.x - anchor.white.x, est.xy.y - anchor.white.y);
      const agrees = distance <= COLOUR_GATES.factoryAgreeXy;
      factoryCrossCheck = {
        available: true,
        agrees,
        unanchoredWhiteXy: est.xy,
        spread: est.spread,
        distanceToAnchor: distance,
      };
      if (!agrees) {
        warnings.push(
          `The phone's factory colour matrices imply a white point ${est.xy.x.toFixed(3)},${est.xy.y.toFixed(3)} that disagrees with the anchored measurement (xy distance ${distance.toFixed(3)}). They were not used; on this device they are generic and do not describe the OLED response.`,
        );
      }
    }
  }

  if (anchor.nominal) {
    warnings.push('Primaries are nominal EDID values, not a unit-measured ICC profile; absolute gamut and white claims carry extra uncertainty.');
  }
  warnings.push('Camera + factory-profile estimate (Level B), not a reference-colorimeter measurement. OLED auto-brightness/window size, off-axis viewing and panel ageing affect absolute luminance and colour.');

  const trusted = trustReasons.length === 0;

  return {
    schema: 'vincent.colour/1',
    createdAt: new Date().toISOString(),
    level: 'B-estimate',
    trusted,
    trustReasons,
    anchor: {
      sourceLabel: anchor.sourceLabel,
      nominal: anchor.nominal,
      whiteLuminanceNits: anchor.whiteLuminanceNits,
    },
    white: {
      xy: whiteXy,
      cct: cctFromXy(whiteXy),
      deltaUVFromD65: deltaUV(whiteXy, D65),
      chromaDeltaEFromAnchor: chromaDE(whiteXy, anchor.white),
      repeatChromaDeltaE: whiteRepeat,
      luminanceNits: whiteLuminanceNits,
    },
    primaries: primaryReport,
    gamutCoverage,
    grays,
    validation: {
      heldOutCount: heldOut.length,
      medianChromaDE: medianHeld,
      maxChromaDE: maxHeld,
      medianRepeatChromaDE: medianRepeat,
      matrixPivotRatio: pivot,
    },
    uncertainty: {
      repeatabilityChromaDE: medianRepeat,
      heldOutMedianChromaDE: medianHeld,
      notes: [
        'Repeatability is the camera noise floor between two passes of the same patches.',
        'Held-out error is the model error on secondaries and grays not used in the fit.',
        'The absolute anchor is the display factory profile; without a reference instrument, drift since that profile was made cannot be separated from a real current shift.',
      ],
    },
    patches,
    matrix,
    factoryCrossCheck,
    warnings,
  };
}
