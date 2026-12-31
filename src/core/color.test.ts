import { describe, expect, it } from 'vitest';
import {
  D65,
  bradfordMatrix,
  bt1886Eval,
  bt1886Params,
  deltaE2000,
  deltaEITP,
  gamutCoverage,
  linearToSrgb,
  pqDecode,
  pqEncode,
  rgbToXyzMatrix,
  srgbToLinear,
  XYZtoLab,
  LabToXYZ,
  XYZtoLuv,
  LuvToXYZ,
  XYZtoXy,
  xyToXYZ,
} from './color';
import { matInv, matMul, matVec, type Mat3, type Vec3 } from './math';
import { PRIMARY_SETS, TARGETS } from './targets';

/* Sharma, Wu, Dalal (2005) CIEDE2000 test data, subset of the published pairs. */
const SHARMA: Array<[Vec3, Vec3, number]> = [
  [[50.0, 2.6772, -79.7751], [50.0, 0.0, -82.7485], 2.0425],
  [[50.0, 3.1571, -77.2803], [50.0, 0.0, -82.7485], 2.8615],
  [[50.0, 2.8361, -74.02], [50.0, 0.0, -82.7485], 3.4412],
  [[50.0, -1.3802, -84.2814], [50.0, 0.0, -82.7485], 1.0],
  [[50.0, -1.1848, -84.8006], [50.0, 0.0, -82.7485], 1.0],
  [[50.0, -0.9009, -85.5211], [50.0, 0.0, -82.7485], 1.0],
  [[50.0, 0.0, 0.0], [50.0, -1.0, 2.0], 2.3669],
  [[50.0, -1.0, 2.0], [50.0, 0.0, 0.0], 2.3669],
  [[50.0, 2.49, -0.001], [50.0, -2.49, 0.0009], 7.1792],
  [[50.0, 2.49, -0.001], [50.0, -2.49, 0.001], 7.1792],
  [[50.0, 2.49, -0.001], [50.0, -2.49, 0.0011], 7.2195],
  [[50.0, 2.49, -0.001], [50.0, -2.49, 0.0012], 7.2195],
  [[50.0, 2.5, 0.0], [73.0, 25.0, -18.0], 27.1492],
  [[50.0, 2.5, 0.0], [61.0, -5.0, 29.0], 22.8977],
  [[50.0, 2.5, 0.0], [56.0, -27.0, -3.0], 31.903],
  [[50.0, 2.5, 0.0], [58.0, 24.0, 15.0], 19.4535],
  [[50.0, 2.5, 0.0], [50.0, 3.1736, 0.5854], 1.0],
  [[50.0, 2.5, 0.0], [50.0, 3.2972, 0.0], 1.0],
  [[50.0, 2.5, 0.0], [50.0, 1.8634, 0.5757], 1.0],
  [[50.0, 2.5, 0.0], [50.0, 3.2592, 0.335], 1.0],
  [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
  [[63.0109, -31.0961, -5.8663], [62.8187, -29.7946, -4.0864], 1.263],
  [[61.2901, 3.7196, -5.3901], [61.4292, 2.248, -4.962], 1.8731],
  [[35.0831, -44.1164, 3.7933], [35.0232, -40.0716, 1.5901], 1.8645],
  [[22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619], 2.0373],
  [[36.4612, 47.858, 18.3852], [36.2715, 50.5065, 21.2231], 1.4146],
  [[90.8027, -2.0831, 1.441], [91.1528, -1.6435, 0.0447], 1.4441],
  [[90.9257, -0.5406, -0.9208], [88.6381, -0.8985, -0.7239], 1.5381],
  [[6.7747, -0.2908, -2.4247], [5.8714, -0.0985, -2.2286], 0.6377],
  [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
];

describe('CIEDE2000 (Sharma test pairs)', () => {
  for (const [a, b, expected] of SHARMA) {
    it(`pair ${a.join(',')} ↔ ${b.join(',')} = ${expected}`, () => {
      expect(deltaE2000(a, b)).toBeCloseTo(expected, 4);
      expect(deltaE2000(b, a)).toBeCloseTo(expected, 4);
    });
  }
});

describe('PQ (ST 2084)', () => {
  it('matches reference code values', () => {
    // Reference: 100 cd/m² → 0.5081, 1000 cd/m² → 0.7518, 10000 cd/m² → 1.0
    expect(pqEncode(100)).toBeCloseTo(0.5081, 3);
    expect(pqEncode(203)).toBeCloseTo(0.5807, 3);
    expect(pqEncode(1000)).toBeCloseTo(0.7518, 3);
    expect(pqEncode(10000)).toBeCloseTo(1.0, 5);
    expect(pqEncode(0)).toBeLessThan(1e-5);
  });
  it('round trips luminance', () => {
    for (const nits of [0.05, 1, 10, 100, 203, 1000, 4000, 10000]) {
      expect(pqDecode(pqEncode(nits))).toBeCloseTo(nits, 4);
    }
  });
});

describe('BT.1886', () => {
  it('hits black and white exactly', () => {
    const p = bt1886Params(100, 0.1);
    expect(bt1886Eval(p, 0)).toBeCloseTo(0.1, 6);
    expect(bt1886Eval(p, 1)).toBeCloseTo(100, 6);
    expect(bt1886Eval(p, 0.5)).toBeGreaterThan(0.1);
    expect(bt1886Eval(p, 0.5)).toBeLessThan(100);
  });
  it('reduces to a pure 2.4 power law when black is zero', () => {
    const p = bt1886Params(100, 0);
    expect(p.a).toBeCloseTo(100, 9);
    expect(p.b).toBeCloseTo(0, 9);
    expect(bt1886Eval(p, 0.5)).toBeCloseTo(100 * Math.pow(0.5, 2.4), 9);
  });
  it('is monotonic', () => {
    const p = bt1886Params(250, 0.05);
    let prev = -1;
    for (let i = 0; i <= 100; i++) {
      const v = bt1886Eval(p, i / 100);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe('sRGB transfer', () => {
  it('round trips', () => {
    for (let i = 0; i <= 255; i++) {
      const s = i / 255;
      expect(linearToSrgb(srgbToLinear(s))).toBeCloseTo(s, 9);
    }
  });
  it('matches known values', () => {
    expect(srgbToLinear(0.5)).toBeCloseTo(0.21404114, 6);
    expect(linearToSrgb(0.21404114)).toBeCloseTo(0.5, 6);
    expect(srgbToLinear(1)).toBeCloseTo(1, 12);
  });
});

describe('Color spaces', () => {
  it('xy ↔ XYZ round trip', () => {
    for (const xy of [{ x: 0.64, y: 0.33 }, { x: 0.3, y: 0.6 }, { x: 0.15, y: 0.06 }, D65]) {
      const out = XYZtoXy(xyToXYZ(xy, 0.4));
      expect(out.x).toBeCloseTo(xy.x, 9);
      expect(out.y).toBeCloseTo(xy.y, 9);
    }
  });
  it('Lab round trip', () => {
    const samples: Vec3[] = [
      [0.4124, 0.2126, 0.0193],
      [0.2, 0.5, 0.6],
      [0.9, 0.85, 0.3],
      [0.02, 0.01, 0.05],
    ];
    for (const s of samples) {
      const back = LabToXYZ(XYZtoLab(s));
      for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(s[i], 9);
    }
  });
  it('Luv round trip', () => {
    const samples: Vec3[] = [
      [0.4124, 0.2126, 0.0193],
      [0.2, 0.5, 0.6],
      [0.9, 0.85, 0.3],
    ];
    for (const s of samples) {
      const back = LuvToXYZ(XYZtoLuv(s));
      for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(s[i], 7);
    }
  });
  it('white maps to L* = 100', () => {
    const lab = XYZtoLab(xyToXYZ(D65));
    expect(lab[0]).toBeCloseTo(100, 6);
    expect(lab[1]).toBeCloseTo(0, 5);
    expect(lab[2]).toBeCloseTo(0, 5);
  });
  it('Bradford adaptation maps source white to destination white', () => {
    const src = { x: 0.314, y: 0.351 };
    const m = bradfordMatrix(src, D65);
    const out = matVec(m, xyToXYZ(src));
    const d = xyToXYZ(D65);
    for (let i = 0; i < 3; i++) expect(out[i]).toBeCloseTo(d[i], 6);
  });
});

describe('RGB → XYZ matrices', () => {
  it('round trips linear RGB through the inverse matrix', () => {
    for (const key of Object.keys(PRIMARY_SETS) as Array<keyof typeof PRIMARY_SETS>) {
      const M = rgbToXyzMatrix({ ...PRIMARY_SETS[key], white: D65 });
      const Minv = matInv(M);
      expect(matMul(M, Minv)[0]).toBeCloseTo(1, 9);
      for (const rgb of [[1, 1, 1], [0.5, 0.25, 0.75], [0.1, 0.9, 0.4]] as Vec3[]) {
        const back = matVec(Minv, matVec(M, rgb));
        for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(rgb[i], 9);
      }
    }
  });
  it('white (1,1,1) lands on the white chromaticity with Y = 1', () => {
    for (const key of Object.keys(PRIMARY_SETS) as Array<keyof typeof PRIMARY_SETS>) {
      const M = rgbToXyzMatrix({ ...PRIMARY_SETS[key], white: D65 });
      const w = matVec(M, [1, 1, 1]);
      expect(w[1]).toBeCloseTo(1, 9);
      const xy = XYZtoXy(w);
      expect(xy.x).toBeCloseTo(D65.x, 6);
      expect(xy.y).toBeCloseTo(D65.y, 6);
    }
  });
  it('sRGB matrix matches the IEC 61966-2-1 values', () => {
    const M = rgbToXyzMatrix({ ...PRIMARY_SETS.rec709, white: D65 });
    expect(M[0]).toBeCloseTo(0.4124, 3);
    expect(M[1]).toBeCloseTo(0.3576, 3);
    expect(M[2]).toBeCloseTo(0.1805, 3);
    expect(M[4]).toBeCloseTo(0.7152, 3);
    expect(M[8]).toBeCloseTo(0.9505, 3);
  });
  it('every target matrix is invertible and finite', () => {
    for (const t of TARGETS) {
      const M: Mat3 = rgbToXyzMatrix({ ...t.primaries, white: t.white });
      expect(M.every(Number.isFinite)).toBe(true);
      expect(Math.abs(matInv(M)[0])).toBeGreaterThan(0.1);
    }
  });
});

describe('Gamut coverage', () => {
  const tri = (k: keyof typeof PRIMARY_SETS) => [PRIMARY_SETS[k].red, PRIMARY_SETS[k].green, PRIMARY_SETS[k].blue];
  it('sRGB covers all of sRGB', () => {
    expect(gamutCoverage(tri('rec709'), tri('rec709'))).toBeCloseTo(1, 9);
  });
  it('sRGB covers about 72% of P3 in xy area', () => {
    const c = gamutCoverage(tri('rec709'), tri('p3'));
    expect(c).toBeGreaterThan(0.7);
    expect(c).toBeLessThan(0.78);
  });
  it('P3 covers all of sRGB', () => {
    expect(gamutCoverage(tri('p3'), tri('rec709'))).toBeCloseTo(1, 9);
  });
  it('P3 covers about 72% of Rec.2020 in xy area', () => {
    // Triangle areas: P3 = 0.1520 xy units, Rec.2020 = 0.2119 xy units.
    const c = gamutCoverage(tri('p3'), tri('rec2020'));
    expect(c).toBeGreaterThan(0.70);
    expect(c).toBeLessThan(0.74);
  });
});

describe('ΔE ITP (BT.2124)', () => {
  it('is zero for identical colors', () => {
    expect(deltaEITP([100, 100, 100], [100, 100, 100])).toBe(0);
  });
  it('grows with a luminance change and is finite at very low light', () => {
    const d1 = deltaEITP([100, 100, 100], [110, 100, 100]);
    const d2 = deltaEITP([100, 100, 100], [200, 100, 100]);
    expect(d1).toBeGreaterThan(0);
    expect(d2).toBeGreaterThan(d1);
    expect(Number.isFinite(deltaEITP([0, 0, 0], [0.01, 0.01, 0.01]))).toBe(true);
  });
});
