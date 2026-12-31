import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { srgbToLinear } from './color';
import { runLiveSession, type LiveHello, type LiveTransport } from './live';
import {
  CUBE_1D_SIZE,
  LUT_STACKING_WARNING,
  VCGT_ENTRIES,
  buildLevelCProfile,
  correctionFor,
  grayResponse,
  iccGeometry,
  previewTables,
  profileBaseName,
  rampFileBytes,
  profileDescription,
  targetResponse,
  writeIccProfile,
  writeProfileCube,
  writeProfileCube1D,
} from './profile';

const HELLO: LiveHello = {
  type: 'hello',
  ok: true,
  device: 'Test Phone',
  sdk: 35,
  bridgeVersion: '1.0.0',
  capabilities: {
    cameraId: '0',
    rawSupported: true,
    manualSensor: true,
    hardwareLevel: 'FULL',
    cfa: 'RGGB',
    lens: '5.4 mm · f/1.9',
    osBuild: 'TEST',
    exposureRangeMs: [0.1, 200],
  },
};

/** Fake phone whose display response is a pure power law with the given gamma. */
function fakePhone(gamma: number): LiveTransport {
  return {
    hello: async () => HELLO,
    request: async (msg) => {
      const v = Math.max(msg.signal[0], msg.signal[1], msg.signal[2]);
      const raw = (msg.exposureMs / 10) * Math.pow(v, gamma);
      const clipped = raw > 0.95;
      const peak = Math.min(raw, 1);
      return {
        type: 'reading',
        patchId: msg.patchId,
        requestId: msg.requestId,
        frames: msg.frames,
        exposureMs: msg.exposureMs,
        mean: [0, 1, 2].map((k) => (msg.signal[k] > 0 ? peak : 0)) as [number, number, number],
        stdErrorPct: 0.1,
        noisePct: 0.1,
        whiteClipPct: clipped ? 5 : 0,
        flags: clipped ? ['clipped'] : [],
        temperatureC: -1,
      };
    },
    end: async () => {},
  };
}

async function liveResult(gamma = 1.8) {
  return runLiveSession({
    transport: fakePhone(gamma),
    display: { id: 1, label: 'Display 1', name: 'Display 1', width: 2560, height: 1440, x: 0, y: 0, scaleFactor: 1, rotation: 0, refreshRate: 60, colorDepth: 24, primary: true },
    targetId: 'srgb',
    showPatch: async () => {},
    settleMs: 0,
  });
}

describe('Level C tone profile', () => {
  it('builds a correction curve that moves the measured response to the target curve', async () => {
    const result = await liveResult(1.8);
    const profile = buildLevelCProfile(result)!;
    expect(profile).not.toBeNull();
    expect(profile.targetCurve).toBe('srgb');
    // The fake display is flatter than sRGB, so the correction must darken mid-tones.
    expect(profile.maxCut).toBeLessThan(0.95);
    expect(profile.maxBoost).toBeCloseTo(1, 2);
    for (const v of [0.05, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9, 0.95]) {
      const after = grayResponse(profile, correctionFor(profile, v));
      expect(after).toBeCloseTo(srgbToLinear(v), 2);
    }
    // White stays white.
    expect(correctionFor(profile, 1)).toBe(1);
    expect(correctionFor(profile, 0)).toBe(0);
    // Curve is monotone.
    for (let i = 1; i < profile.curve.length; i++) expect(profile.curve[i]).toBeGreaterThanOrEqual(profile.curve[i - 1]);
  });

  it('leaves the correction near identity for a display that already matches the target', async () => {
    const result = await liveResult(2.2);
    const profile = buildLevelCProfile(result)!;
    for (const v of [0.2, 0.5, 0.8]) {
      expect(Math.abs(correctionFor(profile, v) - v)).toBeLessThan(0.06);
    }
  });

  it('returns null for results that are not Level C diagnostics', async () => {
    const result = await liveResult(1.8);
    expect(buildLevelCProfile({ ...result, verdict: 'pass' })).toBeNull();
    expect(buildLevelCProfile({ ...result, diagnostic: null })).toBeNull();
  });

  it('preview tables encode before as measured and after as the target, one table per channel', async () => {
    const profile = buildLevelCProfile(await liveResult(1.8))!;
    const { before, after } = previewTables(profile);
    // Before: mid-gray is brighter than sRGB (gamma 1.8 vs ~2.2).
    expect(before[1][128]).toBeGreaterThan(after[1][128]);
    expect(after[0][255]).toBe(255);
    expect(before[0][0]).toBe(0);
    expect(before).toHaveLength(3);
    expect(after).toHaveLength(3);
  });

  it('interpolates the measured knots with a monotone cubic that passes through every knot', async () => {
    const profile = buildLevelCProfile(await liveResult(1.8))!;
    const knots = profile.native;
    expect(knots.length).toBeGreaterThan(10);
    for (const k of knots) expect(grayResponse(profile, k.signal)).toBeCloseTo(k.rel, 9);
    // No interval overshoots its bracketing knots and the curve never reverses.
    for (let i = 0; i < knots.length - 1; i++) {
      let prev = grayResponse(profile, knots[i].signal);
      for (let j = 1; j <= 40; j++) {
        const s = knots[i].signal + ((knots[i + 1].signal - knots[i].signal) * j) / 40;
        const v = grayResponse(profile, s);
        expect(v).toBeGreaterThanOrEqual(knots[i].rel - 1e-12);
        expect(v).toBeLessThanOrEqual(knots[i + 1].rel + 1e-12);
        expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
        prev = v;
      }
    }
  });
});

/** Fake phone with a separate gamma for each display channel (no crosstalk). */
function fakePhoneChannels(
  gammas: [number, number, number],
  opts: { subAdditive?: [number, number, number] } = {},
): LiveTransport {
  return {
    hello: async () => HELLO,
    request: async (msg) => {
      const fullWhite = msg.signal[0] === 1 && msg.signal[1] === 1 && msg.signal[2] === 1;
      const raw = [0, 1, 2].map((k) => {
        const s = msg.signal[k];
        const v = s > 0 ? (msg.exposureMs / 10) * Math.pow(s, gammas[k]) : 0;
        return fullWhite && opts.subAdditive ? v * opts.subAdditive[k] : v;
      });
      const clipped = Math.max(...raw) > 0.95;
      const per = raw.map((v) => Math.min(1, v)) as [number, number, number];
      return {
        type: 'reading',
        patchId: msg.patchId,
        requestId: msg.requestId,
        frames: msg.frames,
        exposureMs: msg.exposureMs,
        mean: per,
        stdErrorPct: 0.1,
        noisePct: 0.1,
        whiteClipPct: clipped ? 5 : 0,
        flags: clipped ? ['clipped'] : [],
        temperatureC: -1,
      };
    },
    end: async () => {},
  };
}

describe('Level C channel balance', () => {
  async function channelResult() {
    return runLiveSession({
      transport: fakePhoneChannels([1.8, 2.2, 2.6]),
      display: { id: 1, label: 'Display 1', name: 'Display 1', width: 2560, height: 1440, x: 0, y: 0, scaleFactor: 1, rotation: 0, refreshRate: 60, colorDepth: 24, primary: true },
      targetId: 'srgb',
      showPatch: async () => {},
      settleMs: 0,
    });
  }

  it('gives each channel its own correction curve from its own ramp', async () => {
    const profile = buildLevelCProfile(await channelResult())!;
    expect(profile.perChannel).toBe(true);
    expect(profile.measuredChannels).toEqual(['r', 'g', 'b']);
    // Each measured channel moves its own response to the target curve.
    for (let ch = 0; ch < 3; ch++) {
      for (const v of [0.2, 0.4, 0.6, 0.8]) {
        const after = grayResponse({ native: profile.nativeChannels[ch as 0 | 1 | 2] }, correctionFor(profile, v, ch as 0 | 1 | 2));
        expect(after).toBeCloseTo(srgbToLinear(v), 2);
      }
      // The channel curves are monotone and end at white.
      const curve = profile.curves[ch as 0 | 1 | 2];
      for (let i = 1; i < curve.length; i++) expect(curve[i]).toBeGreaterThanOrEqual(curve[i - 1]);
      expect(correctionFor(profile, 1, ch as 0 | 1 | 2)).toBe(1);
      expect(correctionFor(profile, 0, ch as 0 | 1 | 2)).toBe(0);
    }
    // Red is flatter (gamma 1.8) and blue is steeper (gamma 2.6), so red needs the larger cut.
    expect(profile.curves[0][512]).toBeLessThan(profile.curves[2][512]);
    expect(profile.channelMidGain[0]).toBeLessThan(profile.channelMidGain[2]);
  });

  it('writes three different vcgt tables and per-channel preview tables', async () => {
    const profile = buildLevelCProfile(await channelResult())!;
    const icc = writeIccProfile(profile, { description: profileDescription(profile, new Date('2026-12-28T12:00:00Z')), createdAt: new Date('2026-12-28T12:00:00Z') });
    const view = new DataView(icc.buffer, icc.byteOffset, icc.byteLength);
    const sig = (o: number) => String.fromCharCode(icc[o], icc[o + 1], icc[o + 2], icc[o + 3]);
    const count = view.getUint32(128);
    let vcgt = -1;
    for (let i = 0; i < count; i++) {
      const base = 132 + i * 12;
      if (sig(base) === 'vcgt') vcgt = view.getUint32(base + 4);
    }
    expect(vcgt).toBeGreaterThan(0);
    const at = (ch: number, i: number) => view.getUint16(vcgt + 18 + (ch * VCGT_ENTRIES + i) * 2);
    expect(at(0, 128)).not.toBe(at(2, 128));
    for (let ch = 0; ch < 3; ch++) {
      expect(at(ch, 128) / 65535).toBeCloseTo(correctionFor(profile, 128 / 255, ch as 0 | 1 | 2), 3);
    }
    const { before } = previewTables(profile);
    expect(before[0][128]).toBeGreaterThan(before[2][128]);
    // The .cube LUT uses the same three curves.
    const cube = writeProfileCube(profile, 3);
    const lines = cube.trim().split('\n');
    // Node with r = 0.5, g = 0, b = 0 is on the red axis: red output uses the red curve.
    const redNode = lines[5 + 0 * 9 + 0 * 3 + 1].split(' ').map(Number);
    expect(redNode[0]).toBeCloseTo(correctionFor(profile, 0.5, 0), 3);
    expect(redNode[1]).toBe(0);
  });

  it('falls back to the gray curve for all channels when no channel tone was measured', async () => {
    const result = await liveResult(1.8);
    const noTone = { ...result, diagnostic: { ...result.diagnostic!, channelTone: undefined } };
    const profile = buildLevelCProfile(noTone)!;
    expect(profile.perChannel).toBe(false);
    expect(profile.measuredChannels).toEqual([]);
    expect(profile.usedChannels).toEqual([]);
    expect(profile.curves[0]).toBe(profile.curve);
    expect(profile.curves[1]).toBe(profile.curve);
    expect(profile.curves[2]).toBe(profile.curve);
    expect(profile.channelFallbackReason).toMatch(/No per-channel ramp measurement/);
  });

  it('rejects per-channel curves when full-drive additivity fails and says why', async () => {
    const transport = fakePhoneChannels([1.8, 2.2, 2.6], { subAdditive: [0.93, 0.92, 0.965] });
    const result = await runLiveSession({
      transport,
      display: { id: 1, label: 'Display 1', name: 'Display 1', width: 2560, height: 1440, x: 0, y: 0, scaleFactor: 1, rotation: 0, refreshRate: 60, colorDepth: 24, primary: true },
      targetId: 'srgb',
      showPatch: async () => {},
      settleMs: 0,
    });
    expect(result.diagnostic!.additivity).not.toBeNull();
    expect(result.diagnostic!.additivity!.passed).toBe(false);
    expect(result.diagnostic!.additivity!.limitPct).toBe(2);
    expect(result.diagnostic!.additivity!.devPct).toBeCloseTo(8, 1);
    expect(result.warnings.some((w) => /Additivity check failed/.test(w))).toBe(true);

    const profile = buildLevelCProfile(result)!;
    // The ramps were measured, but they are not trusted for correction.
    expect(profile.measuredChannels).toEqual(['r', 'g', 'b']);
    expect(profile.usedChannels).toEqual([]);
    expect(profile.perChannel).toBe(false);
    expect(profile.curves[0]).toBe(profile.curve);
    expect(profile.curves[1]).toBe(profile.curve);
    expect(profile.curves[2]).toBe(profile.curve);
    expect(profile.channelFallbackReason).toMatch(/additivity check failed/i);
    expect(profile.channelFallbackReason).toMatch(/8\.0%/);
    expect(profile.channelFallbackReason).toMatch(/gray curve/);

    // The ICC vcgt tables are identical across channels when the fallback applies.
    const icc = writeIccProfile(profile, { description: profileDescription(profile, new Date('2026-12-28T12:00:00Z')) });
    const view = new DataView(icc.buffer, icc.byteOffset, icc.byteLength);
    const sig = (o: number) => String.fromCharCode(icc[o], icc[o + 1], icc[o + 2], icc[o + 3]);
    const count = view.getUint32(128);
    let vcgt = -1;
    for (let i = 0; i < count; i++) {
      const base = 132 + i * 12;
      if (sig(base) === 'vcgt') vcgt = view.getUint32(base + 4);
    }
    const at = (ch: number, i: number) => view.getUint16(vcgt + 18 + (ch * VCGT_ENTRIES + i) * 2);
    expect(at(0, 128)).toBe(at(1, 128));
    expect(at(1, 128)).toBe(at(2, 128));
  });

  it('does not let a report with a loosened or inconsistent additivity object bypass the gate', async () => {
    const result = await channelResult();
    const inconsistent = {
      ...result,
      diagnostic: {
        ...result.diagnostic!,
        additivity: { a: [1, 1, 1] as [number, number, number], devPct: 5, limitPct: 50, passed: true },
      },
    };
    const profile = buildLevelCProfile(inconsistent)!;
    expect(profile.usedChannels).toEqual([]);
    expect(profile.perChannel).toBe(false);
    expect(profile.channelFallbackReason).toMatch(/additivity check failed/i);
    expect(profile.channelFallbackReason).toMatch(/limit 2\.0%/);

    const missing = { ...result, diagnostic: { ...result.diagnostic!, additivity: null } };
    const fallback = buildLevelCProfile(missing)!;
    expect(fallback.measuredChannels).toEqual(['r', 'g', 'b']);
    expect(fallback.usedChannels).toEqual([]);
    expect(fallback.perChannel).toBe(false);
    expect(fallback.channelFallbackReason).toMatch(/could not be checked/);
    expect(fallback.curves[2]).toBe(fallback.curve);
  });

  it('uses per-channel curves only for reliably measured channels when additivity passes', async () => {
    const result = await channelResult();
    const tone = result.diagnostic!.channelTone!.map((t) =>
      t.channel === 'g' ? { ...t, reliable: false } : t,
    );
    const profile = buildLevelCProfile({ ...result, diagnostic: { ...result.diagnostic!, channelTone: tone } })!;
    expect(profile.measuredChannels).toEqual(['r', 'b']);
    expect(profile.usedChannels).toEqual(['r', 'b']);
    expect(profile.perChannel).toBe(true);
    expect(profile.curves[0]).not.toBe(profile.curve);
    expect(profile.curves[1]).toBe(profile.curve);
    expect(profile.curves[2]).not.toBe(profile.curve);
    expect(profile.channelFallbackReason).toMatch(/green/);
    expect(profile.channelFallbackReason).not.toBeNull();
  });
});

describe('Level C tone profile export', () => {
  it('writes an ICC v2 display profile with the expected tags and bounds', async () => {
    const profile = buildLevelCProfile(await liveResult(1.8))!;
    const created = new Date('2026-12-28T12:00:00Z');
    const icc = writeIccProfile(profile, { description: profileDescription(profile, created), createdAt: created });
    const view = new DataView(icc.buffer, icc.byteOffset, icc.byteLength);
    const sig = (o: number) => String.fromCharCode(icc[o], icc[o + 1], icc[o + 2], icc[o + 3]);

    expect(icc.length).toBeGreaterThan(2000);
    expect(icc.length % 4).toBe(0);
    expect(view.getUint32(0)).toBe(icc.length);
    expect(view.getUint32(8)).toBe(0x02100000);
    expect(sig(12)).toBe('mntr');
    expect(sig(16)).toBe('RGB ');
    expect(sig(20)).toBe('XYZ ');
    expect(sig(36)).toBe('acsp');
    expect(sig(80)).toBe('VDSP');
    // PCS illuminant = D50.
    expect(view.getInt32(68) / 65536).toBeCloseTo(0.9642, 3);
    expect(view.getInt32(72) / 65536).toBeCloseTo(1.0, 4);
    expect(view.getInt32(76) / 65536).toBeCloseTo(0.8249, 3);

    const count = view.getUint32(128);
    const tags = new Map<string, { offset: number; size: number }>();
    let prev = '';
    for (let i = 0; i < count; i++) {
      const base = 132 + i * 12;
      const name = sig(base);
      expect(name > prev).toBe(true); // tag table is sorted
      prev = name;
      const offset = view.getUint32(base + 4);
      const size = view.getUint32(base + 8);
      expect(offset).toBeGreaterThanOrEqual(132 + count * 12);
      expect(offset % 4).toBe(0);
      expect(offset + size).toBeLessThanOrEqual(icc.length);
      tags.set(name, { offset, size });
    }
    for (const name of ['desc', 'cprt', 'wtpt', 'chad', 'rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC', 'vcgt']) {
      expect(tags.has(name), name).toBe(true);
    }
    // sRGB D50-adapted colorants (assumed primaries).
    const xyz = (name: string) => {
      const o = tags.get(name)!.offset;
      return [view.getInt32(o + 8) / 65536, view.getInt32(o + 12) / 65536, view.getInt32(o + 16) / 65536];
    };
    expect(xyz('rXYZ')[0]).toBeCloseTo(0.4361, 3);
    expect(xyz('rXYZ')[1]).toBeCloseTo(0.2225, 3);
    expect(xyz('gXYZ')[1]).toBeCloseTo(0.7169, 3);
    expect(xyz('bXYZ')[2]).toBeCloseTo(0.7142, 3);
    // wtpt = D50.
    expect(xyz('wtpt')[0]).toBeCloseTo(0.9642, 3);
    // Shared TRC block: target curve, ends at 1.0.
    const trc = tags.get('rTRC')!;
    expect(sig(trc.offset)).toBe('curv');
    expect(view.getUint32(trc.offset + 8)).toBe(1024);
    expect(view.getUint16(trc.offset + 12 + 1023 * 2)).toBe(65535);
    expect(tags.get('gTRC')!.offset).toBe(trc.offset);
    // desc and cprt carry honest text.
    const descLen = view.getUint32(tags.get('desc')!.offset + 8);
    const desc = Buffer.from(icc.buffer, icc.byteOffset + tags.get('desc')!.offset + 12, descLen - 1).toString('latin1');
    expect(desc).toContain('Level C tone');
    expect(desc).toContain('channel balance');
    const cprtLen = tags.get('cprt')!.size - 9;
    const cprt = Buffer.from(icc.buffer, icc.byteOffset + tags.get('cprt')!.offset + 8, cprtLen).toString('latin1');
    expect(cprt).toContain('not measured');
    expect(cprt).toContain('Not certified');
    // vcgt: Apple tag header (signature, reserved, gamma type u32 = 0 table, channels, entries, entry size) + 3 × 256 16-bit tables.
    const vcgt = tags.get('vcgt')!;
    expect(sig(vcgt.offset)).toBe('vcgt');
    expect(view.getUint32(vcgt.offset + 4)).toBe(0);
    expect(view.getUint32(vcgt.offset + 8)).toBe(0); // table type (not formula, and a full 32-bit field)
    expect(view.getUint16(vcgt.offset + 12)).toBe(3);
    expect(view.getUint16(vcgt.offset + 14)).toBe(VCGT_ENTRIES);
    expect(view.getUint16(vcgt.offset + 16)).toBe(2);
    expect(vcgt.size).toBe(18 + 3 * VCGT_ENTRIES * 2);
    const at = (ch: number, i: number) => view.getUint16(vcgt.offset + 18 + (ch * VCGT_ENTRIES + i) * 2);
    expect(at(0, 0)).toBe(0);
    expect(at(0, VCGT_ENTRIES - 1)).toBe(65535);
    expect(at(0, 128)).toBe(at(1, 128));
    expect(at(1, 128)).toBe(at(2, 128));
    expect(at(0, 128) / 65535).toBeCloseTo(correctionFor(profile, 128 / 255, 0), 3);
    expect(at(1, 128) / 65535).toBeCloseTo(correctionFor(profile, 128 / 255, 1), 3);
    expect(at(2, 128) / 65535).toBeCloseTo(correctionFor(profile, 128 / 255, 2), 3);
    // The ramp file for the Windows helper holds the same three tables (768 little-endian uint16).
    const ramp = rampFileBytes(profile);
    expect(ramp).toHaveLength(1536);
    const rv = new DataView(ramp.buffer);
    expect(rv.getUint16(128 * 2, true)).toBe(at(0, 128));
    expect(rv.getUint16((2 * VCGT_ENTRIES + 128) * 2, true)).toBe(at(2, 128));

    // Dump the profile so an external CMM (LittleCMS via Pillow) can open it too.
    const file = join(tmpdir(), 'vincent-profile-test.icc');
    writeFileSync(file, icc);
  });

  it('writes assumed sRGB colorants for wide-gamut targets too (no false gamut claim)', async () => {
    const result = await liveResult(1.8);
    const profile = { ...buildLevelCProfile(result)!, targetId: 'display-p3' };
    const g = iccGeometry(profile);
    const srgb = iccGeometry({ ...profile, targetId: 'srgb' });
    // Level C does not measure primaries: never declare a wider gamut than the sRGB assumption.
    expect(g.colorants).toEqual(srgb.colorants);
    expect(g.chad).toEqual(srgb.chad);
    // Colorants are positive and sum to the D50 white point.
    for (const c of g.colorants) for (const v of c) expect(v).toBeGreaterThan(-0.01);
    const sum = g.colorants[0].map((_, i) => g.colorants[0][i] + g.colorants[1][i] + g.colorants[2][i]);
    expect(sum[0]).toBeCloseTo(0.9642, 2);
    expect(sum[1]).toBeCloseTo(1.0, 2);
    expect(sum[2]).toBeCloseTo(0.8249, 2);
  });

  it('writes a .cube LUT with the correction curve', async () => {
    const profile = buildLevelCProfile(await liveResult(1.8))!;
    const cube = writeProfileCube(profile);
    expect(cube).toContain('LUT_3D_SIZE 33');
    const lines = cube.trim().split('\n');
    expect(lines).toHaveLength(5 + 33 * 33 * 33);
    // First node is black, last node is white.
    expect(lines[5]).toBe('0.000000 0.000000 0.000000');
    expect(lines[lines.length - 1]).toBe('1.000000 1.000000 1.000000');
  });

  it('exports a 1D .cube with 4096 entries, three curves and the stacking warning', async () => {
    const profile = buildLevelCProfile(await liveResult(1.8))!;
    const cube = writeProfileCube1D(profile);
    expect(CUBE_1D_SIZE).toBe(4096);
    expect(cube).toContain(`LUT_1D_SIZE ${CUBE_1D_SIZE}`);
    expect(cube).toContain(`# ${LUT_STACKING_WARNING}`);
    expect(cube).not.toContain('LUT_3D_SIZE');
    const lines = cube.trim().split('\n');
    const data = lines.filter((l) => /^[0-9.]+ [0-9.]+ [0-9.]+$/.test(l));
    expect(data).toHaveLength(CUBE_1D_SIZE);
    expect(data[0]).toBe('0.000000 0.000000 0.000000');
    expect(data[data.length - 1]).toBe('1.000000 1.000000 1.000000');
    const idx = 1024;
    const v = idx / (CUBE_1D_SIZE - 1);
    const row = data[idx].split(' ').map(Number);
    for (let ch = 0; ch < 3; ch++) {
      expect(row[ch]).toBeCloseTo(correctionFor(profile, v, ch as 0 | 1 | 2), 5);
    }
    // A custom size is honoured and a non-finite size falls back to the default.
    expect(writeProfileCube1D(profile, 17)).toContain('LUT_1D_SIZE 17');
    expect(writeProfileCube1D(profile, Number.NaN)).toContain(`LUT_1D_SIZE ${CUBE_1D_SIZE}`);
  });

  it('names the files from the display and the target', async () => {
    const profile = buildLevelCProfile(await liveResult(1.8))!;
    expect(profileBaseName(profile)).toBe('vincent-display-1-srgb-level-c');
    expect(targetResponse(profile, 1)).toBeCloseTo(1, 6);
  });
});
