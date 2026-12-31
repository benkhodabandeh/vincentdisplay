/**
 * 3D LUT storage, sampling, and `.cube` export.
 */
import { clamp01 } from './math';
import type { Vec3 } from './math';

export interface Lut3D {
  size: number;
  /** size³ × 3 values, red index fastest, then green, then blue. */
  data: Float64Array;
}

export function lut3dIndex(size: number, r: number, g: number, b: number): number {
  return (r + size * (g + size * b)) * 3;
}

export function buildLut3D(size: number, evaluate: (r: number, g: number, b: number) => Vec3): Lut3D {
  const data = new Float64Array(size * size * size * 3);
  let i = 0;
  for (let bi = 0; bi < size; bi++) {
    const b = bi / (size - 1);
    for (let gi = 0; gi < size; gi++) {
      const g = gi / (size - 1);
      for (let ri = 0; ri < size; ri++) {
        const out = evaluate(ri / (size - 1), g, b);
        data[i++] = clamp01(out[0]);
        data[i++] = clamp01(out[1]);
        data[i++] = clamp01(out[2]);
      }
    }
  }
  return { size, data };
}

/** Sample a 3D LUT at (r, g, b) with tetrahedral interpolation. */
export function sampleLut3D(lut: Lut3D, r: number, g: number, b: number): Vec3 {
  const n = lut.size;
  const max = n - 1;
  const x = clamp01(r) * max;
  const y = clamp01(g) * max;
  const z = clamp01(b) * max;
  const x0 = Math.min(Math.floor(x), max - 1);
  const y0 = Math.min(Math.floor(y), max - 1);
  const z0 = Math.min(Math.floor(z), max - 1);
  const rx = x - x0;
  const ry = y - y0;
  const rz = z - z0;
  const d = lut.data;
  const i000 = (x0 + n * (y0 + n * z0)) * 3;
  const sx = 3;
  const sy = n * 3;
  const sz = n * n * 3;
  const out: Vec3 = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const c000 = d[i000 + c];
    const c100 = d[i000 + sx + c];
    const c010 = d[i000 + sy + c];
    const c001 = d[i000 + sz + c];
    const c110 = d[i000 + sx + sy + c];
    const c101 = d[i000 + sx + sz + c];
    const c011 = d[i000 + sy + sz + c];
    const c111 = d[i000 + sx + sy + sz + c];
    let v: number;
    if (rx >= ry) {
      if (ry >= rz) v = c000 + rx * (c100 - c000) + ry * (c110 - c100) + rz * (c111 - c110);
      else if (rx >= rz) v = c000 + rx * (c100 - c000) + rz * (c101 - c100) + ry * (c111 - c101);
      else v = c000 + rz * (c001 - c000) + rx * (c101 - c001) + ry * (c111 - c101);
    } else {
      if (rz >= ry) v = c000 + rz * (c001 - c000) + ry * (c011 - c001) + rx * (c111 - c011);
      else if (rz >= rx) v = c000 + ry * (c010 - c000) + rz * (c011 - c010) + rx * (c111 - c011);
      else v = c000 + ry * (c010 - c000) + rx * (c110 - c010) + rz * (c111 - c110);
    }
    out[c] = clamp01(v);
  }
  return out;
}

/** Sample a 1D monotone curve given as an array. */
export function sampleLut(lut: ArrayLike<number>, v: number): number {
  const n = lut.length - 1;
  const x = clamp01(v) * n;
  const i = Math.min(Math.floor(x), n - 1);
  const t = x - i;
  return lut[i] + (lut[i + 1] - lut[i]) * t;
}

/** Count places where the channel's own axis mapping goes backwards (banding risk). */
export function countAxisReversals(lut: Lut3D): number {
  const n = lut.size;
  const d = lut.data;
  let rev = 0;
  let prev = -1;
  for (let i = 0; i < n; i++) {
    const v = d[lut3dIndex(n, i, i, i)];
    if (v < prev - 1e-6) rev++;
    prev = v;
  }
  return rev;
}

export interface CubeOptions {
  title: string;
  size?: number;
}

/**
 * Write a `.cube` 3D LUT from a LUT sampled at `lut.size`.
 * If the requested cube size differs from the stored size, the stored LUT is resampled.
 */
export function writeCube3D(lut: Lut3D, opts: CubeOptions): string {
  const n = opts.size ?? lut.size;
  const lines: string[] = [];
  lines.push(`TITLE "${opts.title.replace(/"/g, "'")}"`);
  lines.push('# Created by Vincent Display');
  lines.push(`LUT_3D_SIZE ${n}`);
  lines.push('DOMAIN_MIN 0.000000 0.000000 0.000000');
  lines.push('DOMAIN_MAX 1.000000 1.000000 1.000000');
  for (let bi = 0; bi < n; bi++) {
    const b = bi / (n - 1);
    for (let gi = 0; gi < n; gi++) {
      const g = gi / (n - 1);
      for (let ri = 0; ri < n; ri++) {
        const r = ri / (n - 1);
        const out = n === lut.size ? readDirect(lut, ri, gi, bi) : sampleLut3D(lut, r, g, b);
        lines.push(`${out[0].toFixed(6)} ${out[1].toFixed(6)} ${out[2].toFixed(6)}`);
      }
    }
  }
  return lines.join('\n') + '\n';
}

function readDirect(lut: Lut3D, r: number, g: number, b: number): Vec3 {
  const i = lut3dIndex(lut.size, r, g, b);
  return [lut.data[i], lut.data[i + 1], lut.data[i + 2]];
}
