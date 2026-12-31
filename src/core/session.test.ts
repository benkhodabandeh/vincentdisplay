import { describe, expect, it } from 'vitest';
import {
  buildCorrectionLut,
  createAnchor,
  findDisplay,
  findPhone,
  fitChannelResponse,
  invertResponse,
  runSession,
  type SessionResult,
} from './session';
import { countAxisReversals, sampleLut3D, writeCube3D } from './lut';
import { buildLevelCProfile, grayResponse, profileDescription } from './profile';

const IPS = findDisplay('lumen-27-ips')!;
const PHONE = findPhone('pixel-9-pro-main')!;

async function anchorFor(displayId: string, level: 'A' | 'B' = 'A') {
  const d = findDisplay(displayId)!;
  return createAnchor(PHONE, d, level);
}

async function runSdr(
  displayId: string,
  targetId: string,
  opts: { luminance?: number; level?: 'A' | 'B' | 'C'; anchor?: Awaited<ReturnType<typeof anchorFor>> | null } = {},
): Promise<SessionResult> {
  const level = opts.level ?? 'A';
  const anchor = opts.anchor !== undefined ? opts.anchor : level === 'C' ? null : await anchorFor(displayId, level);
  return runSession({
    displayId,
    phoneId: PHONE.id,
    targetId,
    targetLuminance: opts.luminance ?? 100,
    level,
    anchor,
  });
}

describe('Channel response fit', () => {
  it('recovers a pure power law and inverts it', () => {
    const pts = [{ v: 0, y: 0 }, { v: 1, y: 1 }];
    for (let i = 1; i < 16; i++) pts.push({ v: i / 16, y: Math.pow(i / 16, 2.2) });
    const resp = fitChannelResponse(pts);
    expect(resp.usePower).toBe(true);
    expect(resp.gamma).toBeCloseTo(2.2, 2);
    expect(resp.a).toBeCloseTo(1, 2);
    for (const y of [0.001, 0.01, 0.1, 0.5]) {
      const v = invertResponse(resp, y);
      expect(Math.pow(v, 2.2)).toBeCloseTo(y, 3);
    }
  });
  it('falls back to piecewise interpolation for a non power curve', () => {
    const pts = [{ v: 0, y: 0 }, { v: 1, y: 1 }];
    for (let i = 1; i < 16; i++) {
      const v = i / 16;
      pts.push({ v, y: 0.25 * v + 0.75 * Math.pow(v, 5) });
    }
    const resp = fitChannelResponse(pts);
    expect(resp.usePower).toBe(false);
    // Piecewise inversion is exact at the sample points away from black.
    for (const p of pts) {
      if (p.v < 0.2 || p.v === 1) continue;
      expect(invertResponse(resp, p.y)).toBeCloseTo(p.v, 3);
    }
  });
});

describe('Anchor (Level A)', () => {
  it('validates on unseen patches within the gate limits', async () => {
    const a = await anchorFor('lumen-27-ips');
    expect(a.validation.patches).toBeGreaterThanOrEqual(24);
    expect(a.validation.avgDE).toBeLessThanOrEqual(1.0);
    expect(a.validation.maxDE).toBeLessThanOrEqual(2.0);
  });
  it('is bound to a phone and display pair', () => {
    const a = createAnchor(PHONE, IPS, 'A');
    expect(a.phoneId).toBe(PHONE.id);
    expect(a.displayId).toBe(IPS.id);
    expect(a.level).toBe('A');
  });
});

describe('Full SDR session (Level A, simulated hardware)', () => {
  it('calibrates an sRGB IPS panel and passes every gate', async () => {
    const res = await runSdr('lumen-27-ips', 'srgb');
    expect(res.simulated).toBe(true);
    expect(res.verdict).toBe('pass');
    expect(res.after).not.toBeNull();
    expect(res.before).not.toBeNull();
    // Calibration must improve the color set clearly.
    expect(res.after!.overallAvg).toBeLessThan(res.before!.overallAvg);
    expect(res.after!.whitePointDE).toBeLessThanOrEqual(1.0);
    expect(res.after!.grayAvg).toBeLessThanOrEqual(1.0);
    expect(res.after!.grayMax).toBeLessThanOrEqual(2.0);
    expect(res.after!.colorAvg).toBeLessThanOrEqual(1.5);
    expect(res.after!.colorMax).toBeLessThanOrEqual(3.0);
    expect(Math.abs(res.after!.luminanceDevPct)).toBeLessThanOrEqual(5);
    expect(res.after!.luminanceMeasured).toBeCloseTo(100, 0);
    for (const g of res.gates) expect(g.passed).toBe(true);
    expect(res.verify!.length).toBeGreaterThanOrEqual(36);
    // Full sRGB coverage on an sRGB-class panel.
    expect(res.coverage).toBeGreaterThan(0.995);
    expect(res.correction).not.toBeNull();
  });

  it('builds a clean 33³ LUT from the correction', async () => {
    const res = await runSdr('lumen-27-ips', 'srgb');
    const lut = buildCorrectionLut(res.correction!, 33);
    expect(lut.size).toBe(33);
    expect(lut.data.length).toBe(33 * 33 * 33 * 3);
    expect(countAxisReversals(lut)).toBe(0);
    // Black stays black.
    const black = sampleLut3D(lut, 0, 0, 0);
    expect(black[0]).toBeLessThan(0.002);
    expect(black[1]).toBeLessThan(0.002);
    expect(black[2]).toBeLessThan(0.002);
    // White maps to the display signal that produces the target gain
    // (100 cd/m² of a 320 cd/m² panel, inverted through the green gamma).
    const white = sampleLut3D(lut, 1, 1, 1);
    expect(white[1]).toBeCloseTo(Math.pow(res.gains![1], 1 / 2.26), 2);
    expect(white[1]).toBeGreaterThan(0.5);
    expect(white[1]).toBeLessThan(0.7);
    // Neutral axis is monotone.
    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const v = sampleLut3D(lut, i / 20, i / 20, i / 20)[1];
      expect(v).toBeGreaterThanOrEqual(prev - 1e-6);
      prev = v;
    }
    // Mid gray maps lower than its input (panel runs at 31% gain).
    expect(sampleLut3D(lut, 0.5, 0.5, 0.5)[1]).toBeLessThan(0.5);
    expect(sampleLut3D(lut, 0.5, 0.5, 0.5)[1]).toBeGreaterThan(0.2);
  });

  it('is deterministic for the same seed', async () => {
    const anchor = await anchorFor('lumen-27-ips');
    const opts = {
      displayId: 'lumen-27-ips',
      phoneId: PHONE.id,
      targetId: 'display-p3',
      targetLuminance: 100,
      level: 'A' as const,
      anchor,
      seed: 1234,
    };
    const a = await runSession(opts);
    const b = await runSession(opts);
    expect(a.after!.colorAvg).toBe(b.after!.colorAvg);
    expect(a.after!.whitePointDE).toBe(b.after!.whitePointDE);
  });

  it('reports limited gamut when the panel cannot cover the target, and the color gate catches it', async () => {
    const res = await runSdr('lumen-27-ips', 'display-p3');
    expect(res.coverage).not.toBeNull();
    expect(res.coverage!).toBeLessThan(0.9);
    expect(res.coverageLabel).toMatch(/Limited/);
    expect(res.warnings.some((w) => /outside the panel gamut/.test(w))).toBe(true);
    expect(res.verdict).toBe('fail');
    expect(res.gates.find((g) => g.id === 'colorMax')!.passed).toBe(false);
  });

  it('rejects a target luminance the panel cannot reach (gate catches the fault)', async () => {
    const res = await runSdr('lumen-27-ips', 'adobe-rgb', { luminance: 600 });
    expect(res.luminanceLimited).toBe(true);
    const lumGate = res.gates.find((g) => g.id === 'lum')!;
    expect(lumGate.passed).toBe(false);
    expect(res.verdict).toBe('fail');
    expect(res.warnings.some((w) => /above what the panel reaches/.test(w))).toBe(true);
  });

  it('rejects a mismatched anchor and names the cause', async () => {
    const otherDisplay = findDisplay('lumen-32-wide')!;
    const wrongAnchor = createAnchor(PHONE, otherDisplay, 'A');
    await expect(runSdr('lumen-27-ips', 'srgb', { anchor: wrongAnchor })).rejects.toThrow(/does not match this phone and display/);
  });

  it('requires an anchor for Level A/B', async () => {
    await expect(runSdr('lumen-27-ips', 'srgb', { anchor: null })).rejects.toThrow(/needs an anchor/);
  });

  it('refuses HDR targets until the HDR phase ships', async () => {
    const anchor = await anchorFor('nova-34-miniled');
    await expect(runSdr('nova-34-miniled', 'hdr10', { anchor })).rejects.toThrow(/HDR/);
  });
});

describe('Sessions on other panel types', () => {
  const cases: Array<[string, string, RegExp]> = [
    ['lumen-32-wide', 'display-p3', /Full coverage/],
    ['nova-34-miniled', 'srgb', /Full coverage/],
    ['noir-27-qdoled', 'srgb', /Full coverage/],
    ['aurora-42-woled', 'srgb', /Full coverage/],
  ];
  for (const [id, targetId, label] of cases) {
    it(`completes on ${id} (${targetId}) and passes the gates`, async () => {
      const res = await runSdr(id, targetId);
      expect(res.verdict).toBe('pass');
      expect(res.coverageLabel).toMatch(label);
      expect(res.after!.overallAvg).toBeLessThanOrEqual(1.5);
      expect(res.after!.overallAvg).toBeLessThan(res.before!.overallAvg);
      expect(res.tone).not.toBeNull();
      expect(res.tone!.length).toBeGreaterThanOrEqual(11);
      expect(res.correction!.curves.length).toBe(3);
    });
  }
});

describe('Level B (spectrally modelled)', () => {
  it('passes with higher uncertainty and is never marked certified', async () => {
    const res = await runSdr('lumen-27-ips', 'srgb', { level: 'B' });
    expect(res.level).toBe('B');
    expect(res.anchor!.level).toBe('B');
    expect(res.anchor!.uncertaintyDE).toBeGreaterThan(0);
    expect(res.levelName).toMatch(/Spectrally modelled/);
    expect(res.verdict).toBe('pass');
    const anchorGate = res.gates.find((g) => g.id === 'anchor')!;
    expect(anchorGate.passed).toBeNull();
    expect(anchorGate.detail).toMatch(/Not certified/);
  });
});

describe('Level C (unanchored diagnostic)', () => {
  it('produces tone diagnostics only and never claims ΔE, nits, white point or gamut', async () => {
    const res = await runSdr('lumen-27-ips', 'srgb', { level: 'C' });
    expect(res.simulated).toBe(true);
    expect(res.verdict).toBe('diagnostic');
    expect(res.after).toBeNull();
    expect(res.before).toBeNull();
    expect(res.correction).toBeNull();
    expect(res.coverage).toBeNull();
    expect(res.verify).toBeNull();
    expect(res.anchor).toBeNull();
    expect(res.native.whiteXy).toEqual({ x: 0, y: 0 });
    expect(res.native.whiteNits).toBe(0);
    expect(res.diagnostic).not.toBeNull();
    const d = res.diagnostic!;
    expect(d.points.length).toBe(21);
    expect(d.points.map((p) => p.signal)).toEqual([...d.points.map((p) => p.signal)].sort((a, b) => a - b));
    // Black subtraction: the black patch sits at zero relative luminance.
    expect(d.points.find((p) => p.signal === 0)!.rel).toBeCloseTo(0, 6);
    expect(d.points.find((p) => p.signal === 1)!.rel).toBeCloseTo(1, 6);
    // Measured gamma of the IPS preset is between its channel gammas.
    expect(d.measuredGamma).toBeGreaterThan(1.9);
    expect(d.measuredGamma).toBeLessThan(2.5);
    expect(d.gammaTarget).toBe('sRGB piecewise (≈2.2)');
    // Simulated Level C mirrors live semantics: per-channel tone, additivity
    // gate and channel balance from 50% primaries against their own full drive.
    expect(d.channelTone).toBeDefined();
    expect(d.channelTone!.length).toBe(3);
    for (const t of d.channelTone!) {
      expect(t.reliable).toBe(true);
      expect(t.points.length).toBe(16);
      expect(t.gamma).toBeGreaterThan(1.9);
      expect(t.gamma).toBeLessThan(2.5);
    }
    expect(d.additivity).toBeDefined();
    expect(d.additivity!.passed).toBe(true);
    expect(d.additivity!.limitPct).toBe(2);
    expect(d.additivity!.devPct).toBeLessThan(2);
    expect(Number.isFinite(d.channelBalance.rg)).toBe(true);
    expect(Number.isFinite(d.channelBalance.bg)).toBe(true);
    expect(d.channelBalance.rg).toBeGreaterThan(0.9);
    expect(d.channelBalance.rg).toBeLessThan(1.1);
    expect(d.note).toMatch(/Black-subtracted/);
    expect(d.note).toMatch(/additivity/);
    expect(res.gates.every((g) => g.passed === null)).toBe(true);
    expect(res.warnings[0]).toMatch(/diagnostic mode/i);
    expect(res.warnings.some((w) => /simulated virtual display/i.test(w))).toBe(true);
  });

  it('labels a BT.1886 target correctly at Level C', async () => {
    const res = await runSdr('lumen-27-ips', 'rec709', { level: 'C' });
    expect(res.diagnostic!.gammaTarget).toBe('BT.1886 (γ 2.4)');
  });

  it('builds a Level C profile with per-channel curves only when additivity passed', async () => {
    const res = await runSdr('lumen-27-ips', 'srgb', { level: 'C' });
    const profile = buildLevelCProfile(res)!;
    expect(profile).not.toBeNull();
    expect(profile.additivity!.passed).toBe(true);
    expect(profile.measuredChannels).toEqual(['r', 'g', 'b']);
    expect(profile.usedChannels).toEqual(['r', 'g', 'b']);
    expect(profile.perChannel).toBe(true);
    expect(profile.channelFallbackReason).toBeNull();
    // Each channel keeps its own preset gamma (2.18 / 2.26 / 2.12).
    expect(grayResponse(profile, 0.5)).toBeGreaterThan(0.18);
    expect(grayResponse(profile, 0.5)).toBeLessThan(0.26);
    expect(profile.nativeChannels[0][Math.floor(profile.nativeChannels[0].length / 2)].rel).toBeGreaterThan(0);
  });

  it('falls back to the gray curve for all channels when additivity fails (WOLED white boost)', async () => {
    const res = await runSdr('aurora-42-woled', 'srgb', { level: 'C' });
    const d = res.diagnostic!;
    expect(d.channelTone!.every((t) => t.reliable)).toBe(true);
    expect(d.additivity).not.toBeNull();
    expect(d.additivity!.passed).toBe(false);
    expect(d.additivity!.devPct).toBeGreaterThan(2);
    expect(res.warnings.some((w) => /Additivity check failed/.test(w))).toBe(true);
    const profile = buildLevelCProfile(res)!;
    expect(profile).not.toBeNull();
    expect(profile.measuredChannels).toEqual(['r', 'g', 'b']);
    expect(profile.usedChannels).toEqual([]);
    expect(profile.perChannel).toBe(false);
    expect(profile.channelFallbackReason).toMatch(/Full-drive additivity check failed/);
    expect(profile.channelFallbackReason).toMatch(/All three channels use the gray curve/);
    expect(profile.curves[0]).toBe(profile.curve);
    expect(profile.curves[1]).toBe(profile.curve);
    expect(profile.curves[2]).toBe(profile.curve);
    const desc = profileDescription(profile, new Date('2026-12-30T12:00:00Z'));
    expect(desc).toContain('Level C gray tone');
    expect(desc).not.toContain('channel balance');
  });
});

describe('LUT export', () => {
  it('writes a valid 33³ .cube file', async () => {
    const res = await runSdr('lumen-27-ips', 'srgb');
    const lut = buildCorrectionLut(res.correction!, 33);
    const cube = writeCube3D(lut, { title: 'Vincent Display sRGB Lumen 27', size: 33 });
    const lines = cube.trim().split('\n');
    expect(lines[0]).toContain('TITLE');
    expect(lines).toContain('LUT_3D_SIZE 33');
    const data = lines.filter((l) => /^[0-9.]+ [0-9.]+ [0-9.]+$/.test(l));
    expect(data.length).toBe(33 * 33 * 33);
    // The first data triple is black, the last is white scaled to the target gain.
    expect(data[0]).toBe('0.000000 0.000000 0.000000');
  });

  it('can resample the correction to a 65³ cube', async () => {
    const res = await runSdr('lumen-27-ips', 'srgb');
    const lut33 = buildCorrectionLut(res.correction!, 33);
    const cube = writeCube3D(lut33, { title: '65 cube', size: 65 });
    const data = cube.trim().split('\n').filter((l) => /^[0-9.]+ [0-9.]+ [0-9.]+$/.test(l));
    expect(data.length).toBe(65 * 65 * 65);
  });
});
