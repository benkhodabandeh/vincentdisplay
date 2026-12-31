import { describe, expect, it } from 'vitest';
import {
  buildDisplayAnchor,
  decodeEdid,
  iccNativeAnchor,
  parseIccProfile,
  selectIccForEdid,
  type DisplayAnchor,
} from './display-anchor';
import {
  buildColourReport,
  fitRateToXyz,
  pivotRatio3,
  type ColourSample,
} from './camera-colour';
import { runColourSession, COLOUR_PATCHES } from './colour-session';
import { rgbToXyzMatrix, xyToXYZ, cctFromXy, type XY } from './color';
import type { LiveTransport, LiveMeasureCommand, LiveReply } from './live';
import type { Mat3, Vec3 } from './math';

/* ------------------------------------------------------------------ */
/* EDID                                                                 */
/* ------------------------------------------------------------------ */

function makeEdid(coords: { r: XY; g: XY; b: XY; w: XY }, name = 'TEST-PANEL'): Uint8Array {
  const b = new Uint8Array(128);
  b.set([0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00], 0);
  // x and y share the low-byte packing byte.
  const pack = (x: number, y: number, msbX: number, msbY: number, lsb: number, shiftX: number, shiftY: number) => {
    const vx = Math.round(x * 1024);
    const vy = Math.round(y * 1024);
    b[msbX] = (vx >> 2) & 0xff;
    b[msbY] = (vy >> 2) & 0xff;
    b[lsb] |= ((vx & 0x3) << shiftX) | ((vy & 0x3) << shiftY);
  };
  pack(coords.r.x, coords.r.y, 27, 28, 25, 6, 4);
  pack(coords.g.x, coords.g.y, 29, 30, 25, 2, 0);
  pack(coords.b.x, coords.b.y, 31, 32, 26, 6, 4);
  pack(coords.w.x, coords.w.y, 33, 34, 26, 2, 0);
  // Monitor name descriptor at offset 54.
  b[54 + 3] = 0xfc;
  for (let i = 0; i < name.length && i < 13; i++) b[54 + 5 + i] = name.charCodeAt(i);
  b[127] = 0;
  let sum = 0;
  for (let i = 0; i < 127; i++) sum += b[i];
  b[127] = (256 - (sum % 256)) % 256;
  return b;
}

const SRGB: { r: XY; g: XY; b: XY; w: XY } = {
  r: { x: 0.64, y: 0.33 },
  g: { x: 0.3, y: 0.6 },
  b: { x: 0.15, y: 0.06 },
  w: { x: 0.3127, y: 0.329 },
};

describe('decodeEdid', () => {
  it('reads the panel name from an FE text descriptor when no FC name exists', () => {
    const edid = makeEdid(SRGB, '');
    edid[54 + 3] = 0x00;
    edid[108 + 3] = 0xfe;
    const name = 'ATNA60YV02-0';
    for (let i = 0; i < name.length && i < 13; i++) edid[108 + 5 + i] = name.charCodeAt(i);
    expect(decodeEdid(edid)?.name).toBe('ATNA60YV02-0');
  });

  it('round-trips chromaticity and the monitor name', () => {
    const edid = makeEdid(SRGB, 'ATNA60YV02');
    const info = decodeEdid(edid)!;
    expect(info).not.toBeNull();
    expect(info.name).toBe('ATNA60YV02');
    expect(info.primaries.red.x).toBeCloseTo(0.64, 2);
    expect(info.primaries.green.y).toBeCloseTo(0.6, 2);
    expect(info.primaries.blue.x).toBeCloseTo(0.15, 2);
    expect(info.white.x).toBeCloseTo(0.3127, 2);
    expect(info.white.y).toBeCloseTo(0.329, 2);
  });

  it('rejects bytes that are not an EDID', () => {
    expect(decodeEdid(new Uint8Array(128))).toBeNull();
    expect(decodeEdid(null)).toBeNull();
    expect(decodeEdid(new Uint8Array(64))).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* ICC parser                                                           */
/* ------------------------------------------------------------------ */

class IccWriter {
  bytes: number[] = [];
  tags: Array<{ sig: string; data: number[] }> = [];
  addTag(sig: string, data: number[]) {
    this.tags.push({ sig, data });
  }
  xyzTag(x: number, y: number, z: number): number[] {
    const d = [0x58, 0x59, 0x5a, 0x20, 0, 0, 0, 0];
    for (const v of [x, y, z]) {
      const i = Math.round(v * 65536);
      d.push((i >> 24) & 0xff, (i >> 16) & 0xff, (i >> 8) & 0xff, i & 0xff);
    }
    return d;
  }
  sf32Tag(m: number[]): number[] {
    const d = [0x73, 0x66, 0x33, 0x32, 0, 0, 0, 0];
    for (const v of m) {
      const i = Math.round(v * 65536);
      d.push((i >> 24) & 0xff, (i >> 16) & 0xff, (i >> 8) & 0xff, i & 0xff);
    }
    return d;
  }
  descTag(text: string): number[] {
    const ascii = [...text].map((c) => c.charCodeAt(0));
    const len = ascii.length + 1;
    const d = [0x64, 0x65, 0x73, 0x63, 0, 0, 0, 0];
    d.push((len >> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff);
    d.push(...ascii, 0);
    return d;
  }
  build(): Uint8Array {
    const header = new Array(128).fill(0);
    // size filled later
    header[12] = 0x6d; header[13] = 0x6e; header[14] = 0x74; header[15] = 0x72; // mntr
    header[16] = 0x52; header[17] = 0x47; header[18] = 0x42; header[19] = 0x20; // RGB
    header[20] = 0x58; header[21] = 0x59; header[22] = 0x5a; header[23] = 0x20; // XYZ
    header[36] = 0x61; header[37] = 0x63; header[38] = 0x73; header[39] = 0x70; // acsp
    const tableStart = 128;
    const tableBytes = 4 + this.tags.length * 12;
    let dataOff = tableStart + tableBytes;
    const table: number[] = [];
    table.push((this.tags.length >> 24) & 0xff, (this.tags.length >> 16) & 0xff, (this.tags.length >> 8) & 0xff, this.tags.length & 0xff);
    const data: number[] = [];
    for (const t of this.tags) {
      const off = dataOff + data.length;
      table.push(...[...t.sig].map((c) => c.charCodeAt(0)));
      table.push((off >> 24) & 0xff, (off >> 16) & 0xff, (off >> 8) & 0xff, off & 0xff);
      table.push((t.data.length >> 24) & 0xff, (t.data.length >> 16) & 0xff, (t.data.length >> 8) & 0xff, t.data.length & 0xff);
      data.push(...t.data);
    }
    const out = [...header, ...table, ...data];
    const size = out.length;
    out[0] = (size >> 24) & 0xff; out[1] = (size >> 16) & 0xff; out[2] = (size >> 8) & 0xff; out[3] = size & 0xff;
    return Uint8Array.from(out);
  }
}

function srgbIccBytes(): Uint8Array {
  const m = rgbToXyzMatrix({ red: SRGB.r, green: SRGB.g, blue: SRGB.b, white: SRGB.w });
  const w = xyToXYZ(SRGB.w);
  const icc = new IccWriter();
  icc.addTag('rXYZ', icc.xyzTag(m[0], m[3], m[6]));
  icc.addTag('gXYZ', icc.xyzTag(m[1], m[4], m[7]));
  icc.addTag('bXYZ', icc.xyzTag(m[2], m[5], m[8]));
  icc.addTag('wtpt', icc.xyzTag(w[0], w[1], w[2]));
  icc.addTag('lumi', icc.xyzTag(w[0] * 120, 120, w[2] * 120));
  icc.addTag('chad', icc.sf32Tag([1, 0, 0, 0, 1, 0, 0, 0, 1]));
  icc.addTag('desc', icc.descTag('Synthetic sRGB Display'));
  return icc.build();
}

describe('parseIccProfile', () => {
  it('parses XYZ, chad, lumi and description', () => {
    const info = parseIccProfile(srgbIccBytes(), 'synthetic.icm')!;
    expect(info).not.toBeNull();
    expect(info.description).toBe('Synthetic sRGB Display');
    expect(info.luminanceNits).toBeCloseTo(120, 0);
    expect(info.chad).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const native = iccNativeAnchor(info);
    expect(native.primaries.red.x).toBeCloseTo(0.64, 3);
    expect(native.white.y).toBeCloseTo(0.329, 3);
  });

  it('rejects non-ICC bytes', () => {
    expect(parseIccProfile(new Uint8Array(200))).toBeNull();
    expect(parseIccProfile(null)).toBeNull();
  });

  it('builds an ICC anchor and falls back to EDID', () => {
    const edid = makeEdid(SRGB);
    const anchor = buildDisplayAnchor({ edid, icc: { bytes: srgbIccBytes(), fileName: 's.icm' } })!;
    expect(anchor.source).toBe('icc+edid');
    expect(anchor.nominal).toBe(false);
    expect(anchor.whiteLuminanceNits).toBeCloseTo(120, 0);
    expect(anchor.primaries.green.y).toBeCloseTo(0.6, 2);

    const edidOnly = buildDisplayAnchor({ edid })!;
    expect(edidOnly.source).toBe('edid');
    expect(edidOnly.nominal).toBe(true);
    expect(edidOnly.whiteLuminanceNits).toBeNull();
  });

  it('selects the ICC whose name matches the EDID panel token', () => {
    const edid = makeEdid(SRGB, 'ATNA60YV02');
    const edidInfo = decodeEdid(edid)!;
    const generic = { bytes: srgbIccBytes(), fileName: 'generic.icm' };
    const matching = { bytes: srgbIccBytes(), fileName: 'ATNA60YV02_factory.icm' };
    const chosen = selectIccForEdid([generic, matching], edidInfo.name);
    expect(chosen?.fileName).toBe('ATNA60YV02_factory.icm');
  });

  it('prefers a factory profile over newer app-generated tone profiles', () => {
    const generated = { bytes: srgbIccBytes(), fileName: 'Vincent_gamma26_v3.icm', modifiedMs: 9_000_000_000 };
    const factory = { bytes: srgbIccBytes(), fileName: 'ASUS_ATNA60YV02.icm', modifiedMs: 1_000_000_000 };
    expect(selectIccForEdid([generated, factory], 'ATNA60YV02')?.fileName).toBe('ASUS_ATNA60YV02.icm');
  });
});

/* ------------------------------------------------------------------ */
/* Anchored fit + report                                                */
/* ------------------------------------------------------------------ */

function srgbAnchor(): DisplayAnchor {
  return {
    source: 'icc',
    sourceLabel: 'test',
    nominal: false,
    primaries: { red: SRGB.r, green: SRGB.g, blue: SRGB.b },
    white: SRGB.w,
    whiteLuminanceNits: 300,
    profileName: 'test',
    edidName: null,
    iccFileName: 't.icm',
    warnings: [],
  };
}

/** A perfectly linear fake camera: rate = Cam · displayXYZ (arbitrary scale). */
const CAM: Mat3 = [0.9, 0.12, 0.05, 0.1, 1.05, 0.08, 0.04, 0.1, 0.95];

function displayXyz(signal: [number, number, number], anchor: DisplayAnchor): Vec3 {
  const m = rgbToXyzMatrix({
    red: anchor.primaries.red,
    green: anchor.primaries.green,
    blue: anchor.primaries.blue,
    white: anchor.white,
  });
  const lin = signal.map((v) => Math.pow(v, 2.2)) as Vec3;
  return [
    m[0] * lin[0] + m[1] * lin[1] + m[2] * lin[2],
    m[3] * lin[0] + m[4] * lin[1] + m[5] * lin[2],
    m[6] * lin[0] + m[7] * lin[1] + m[8] * lin[2],
  ];
}

function camRate(signal: [number, number, number], anchor: DisplayAnchor): Vec3 {
  const xyz = displayXyz(signal, anchor);
  const r = [
    CAM[0] * xyz[0] + CAM[1] * xyz[1] + CAM[2] * xyz[2],
    CAM[3] * xyz[0] + CAM[4] * xyz[1] + CAM[5] * xyz[2],
    CAM[6] * xyz[0] + CAM[7] * xyz[1] + CAM[8] * xyz[2],
  ] as Vec3;
  // Normalize scale so white peak rate is ~0.04/ms like the real phone.
  const w = [
    CAM[0] * 1 + CAM[1] * 1 + CAM[2] * 1,
    CAM[3] * 1 + CAM[4] * 1 + CAM[5] * 1,
    CAM[6] * 1 + CAM[7] * 1 + CAM[8] * 1,
  ];
  const scale = 0.04 / Math.max(...w);
  return [r[0] * scale, r[1] * scale, r[2] * scale];
}

function samplesFor(anchor: DisplayAnchor, pass: number, perturb?: (role: string, rate: Vec3) => Vec3): ColourSample[] {
  return COLOUR_PATCHES.map((p) => {
    let rate = camRate(p.signal, anchor);
    if (perturb) rate = perturb(p.role, rate);
    return {
      label: p.label,
      role: p.role,
      signal: p.signal,
      rate,
      exposureMs: p.expHintMs,
      stdErrorPct: 0.05,
      flags: [],
      pass,
    };
  });
}

describe('fitRateToXyz / pivotRatio3', () => {
  it('recovers a known linear map', () => {
    const anchor = srgbAnchor();
    const rows = (['red', 'green', 'blue', 'white'] as const).map((role) => {
      const sig = role === 'white' ? [1, 1, 1] as [number, number, number]
        : role === 'red' ? [1, 0, 0] as [number, number, number]
        : role === 'green' ? [0, 1, 0] as [number, number, number]
        : [0, 0, 1] as [number, number, number];
      return { rate: camRate(sig, anchor), xyz: displayXyz(sig, anchor) };
    });
    const M = fitRateToXyz(rows);
    // M · rate(white) ≈ white XYZ (Y=1).
    const w = camRate([1, 1, 1], anchor);
    const out: Vec3 = [
      M[0] * w[0] + M[1] * w[1] + M[2] * w[2],
      M[3] * w[0] + M[4] * w[1] + M[5] * w[2],
      M[6] * w[0] + M[7] * w[1] + M[8] * w[2],
    ];
    expect(out[1]).toBeCloseTo(1, 2);
  });

  it('reports a small ratio for separated primaries and large for near-singular', () => {
    const good: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    expect(pivotRatio3(good)).toBeLessThan(3);
    const bad: Mat3 = [1, 1, 1, 1, 1, 1 + 1e-7, 0, 1, 1];
    expect(pivotRatio3(bad)).toBeGreaterThan(1000);
  });

  it('CCT anchors are correct', () => {
    expect(cctFromXy({ x: 0.3127, y: 0.329 })).toBeGreaterThan(6400);
    expect(cctFromXy({ x: 0.4476, y: 0.4074 })).toBeLessThan(3000);
  });
});

describe('buildColourReport', () => {
  it('produces a trusted report for an ideal linear camera', () => {
    const anchor = srgbAnchor();
    const s1 = samplesFor(anchor, 1);
    const s2 = samplesFor(anchor, 2);
    const report = buildColourReport({ anchor, samples: s1, repeatSamples: s2 });
    expect(report.trusted).toBe(true);
    expect(report.white.xy.x).toBeCloseTo(0.3127, 2);
    expect(report.white.xy.y).toBeCloseTo(0.329, 2);
    expect(report.white.luminanceNits).toBeGreaterThan(250);
    expect(report.gamutCoverage.sRGB).toBeGreaterThan(0.98);
    expect(report.validation.maxChromaDE).toBeLessThan(2);
    expect(report.validation.medianRepeatChromaDE).toBeLessThan(0.5);
    for (const g of report.grays) expect(g.chromaDeltaE).toBeLessThan(2);
  });

  it('marks the report untrusted when held-out colours are biased', () => {
    const anchor = srgbAnchor();
    // Rotate the cyan/magenta/yellow camera responses strongly (spectral mismatch).
    const s1 = samplesFor(anchor, 1, (role, rate) => {
      if (role === 'cyan' || role === 'magenta' || role === 'yellow') {
        return [rate[0] * 0.6, rate[1] * 1.35, rate[2] * 0.7];
      }
      return rate;
    });
    const report = buildColourReport({ anchor, samples: s1 });
    expect(report.trusted).toBe(false);
    expect(report.trustReasons.join(' ')).toMatch(/independent|error|ΔE/);
  });
});

/* ------------------------------------------------------------------ */
/* Session orchestration                                                */
/* ------------------------------------------------------------------ */

function colourFakeTransport(anchor: DisplayAnchor, opts: { clipFirstWhite?: boolean } = {}): { transport: LiveTransport; ended: boolean } {
  let ended = false;
  let whiteAttempts = 0;
  const transport: LiveTransport = {
    hello: async () => ({
      type: 'hello', ok: true, device: 'Pixel 7a', bridgeVersion: '1.2.0',
      capabilities: { cameraId: '0', rawSupported: true, manualSensor: true, cfa: 'RGGB', colourMatrices: { pairs: [] } },
    }),
    request: async (msg: LiveMeasureCommand): Promise<LiveReply> => {
      // Recover the patch signal from the command (the session sends it).
      const sig = msg.signal;
      const role = COLOUR_PATCHES.find((p) => p.id === msg.patchId)?.role ?? 'gray';
      const rate = camRate(sig, anchor);
      if (opts.clipFirstWhite && role === 'white') {
        whiteAttempts++;
        if (whiteAttempts === 1) {
          return {
            type: 'reading', patchId: msg.patchId, requestId: msg.requestId, frames: 8,
            exposureMs: msg.exposureMs, mean: [1, 1, 1], stdErrorPct: 0, whiteClipPct: 50, flags: ['clipped'], temperatureC: -1,
          };
        }
      }
      const mean = rate.map((v) => Math.min(0.98, v * msg.exposureMs)) as [number, number, number];
      return {
        type: 'reading', patchId: msg.patchId, requestId: msg.requestId, frames: 8,
        exposureMs: msg.exposureMs, mean, stdErrorPct: 0.05, whiteClipPct: 0, flags: [], temperatureC: -1,
      };
    },
    end: async () => { ended = true; },
  };
  return { transport, get ended() { return ended; } };
}

describe('runColourSession', () => {
  it('measures two passes and returns a trusted report', async () => {
    const anchor = srgbAnchor();
    const fake = colourFakeTransport(anchor);
    const shown: Array<[number, number, number]> = [];
    const report = await runColourSession({
      transport: fake.transport,
      anchor,
      showPatch: async (s) => { shown.push(s); },
      settleMs: 0,
      passes: 2,
    });
    expect(report.schema).toBe('vincent.colour/1');
    expect(report.trusted).toBe(true);
    expect(shown.length).toBe(COLOUR_PATCHES.length * 2);
    expect(fake.ended).toBe(true);
  });

  it('retries a clipped first attempt and still succeeds', async () => {
    const anchor = srgbAnchor();
    const fake = colourFakeTransport(anchor, { clipFirstWhite: true });
    const report = await runColourSession({
      transport: fake.transport, anchor, showPatch: async () => {}, settleMs: 0, passes: 1,
    });
    expect(report.trusted).toBe(true);
  });

  it('throws when the phone keeps returning errors', async () => {
    const anchor = srgbAnchor();
    const transport: LiveTransport = {
      hello: async () => ({ type: 'hello', ok: true, bridgeVersion: '1.2.0', capabilities: {} }),
      request: async (msg) => ({ type: 'error', patchId: msg.patchId, requestId: msg.requestId, code: 'BUSY', message: 'busy' }),
      end: async () => {},
    };
    await expect(runColourSession({ transport, anchor, showPatch: async () => {}, settleMs: 0, passes: 1 }))
      .rejects.toThrow(/could not measure/);
  });

  it('stops early with a clear message when the phone sees no light', async () => {
    let ended = false;
    const transport: LiveTransport = {
      hello: async () => ({ type: 'hello', ok: true, bridgeVersion: '1.2.0', capabilities: {} }),
      request: async (msg) => ({
        type: 'reading', patchId: msg.patchId, requestId: msg.requestId, frames: 8,
        exposureMs: msg.exposureMs, mean: [0, 0, 0], stdErrorPct: 0, whiteClipPct: 0,
        flags: ['near-floor'], temperatureC: -1,
      }),
      end: async () => { ended = true; },
    };
    await expect(runColourSession({ transport, anchor: srgbAnchor(), showPatch: async () => {}, settleMs: 0, passes: 1 }))
      .rejects.toThrow(/sees no light/);
    expect(ended).toBe(true);
  });
});
