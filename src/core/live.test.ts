import { describe, expect, it } from 'vitest';
import {
  LIVE_LIMITS,
  buildLivePattern,
  runLiveSession,
  type LiveHello,
  type LiveMeasureCommand,
  type LiveReply,
  type LiveSessionInput,
  type LiveTransport,
} from './live';

const DISPLAY = {
  id: 1,
  label: 'Display 1',
  name: 'Display 1',
  width: 2560,
  height: 1440,
  x: 0,
  y: 0,
  scaleFactor: 1,
  rotation: 0,
  refreshRate: 60,
  colorDepth: 24,
  primary: true,
};

const HELLO: LiveHello = {
  type: 'hello',
  ok: true,
  device: 'Google Pixel 7a',
  sdk: 35,
  bridgeVersion: '1.0.0',
  capabilities: {
    cameraId: '0',
    rawSupported: true,
    manualSensor: true,
    hardwareLevel: 'LEVEL_3',
    cfa: 'RGGB',
    lens: '5.4 mm · f/1.9',
    osBuild: 'TEST',
    isoRange: [50, 3200],
    exposureRangeMs: [0.1, 200],
  },
};

/**
 * A fake phone: the camera signal follows the display gamma, the exposure
 * scales the signal, and a high signal clips at RAW full scale.
 */
function fakePhone(
  opts: {
    gain?: number;
    wrongIdOnce?: boolean;
    errorOnce?: string;
    gamma?: number;
    noChannel?: number;
    /** Camera response to the display primaries: row = camera channel, column = display channel. */
    crosstalk?: number[][];
    /** Per-camera-channel multiplier on full white only (emulates display power limiting). */
    subAdditive?: [number, number, number];
    /** Display black floor: constant response per unit exposure added to every camera channel. */
    offset?: number;
  } = {},
) {
  const gain = opts.gain ?? 1.0;
  const gamma = opts.gamma ?? 2.2;
  const xt = opts.crosstalk ?? [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const seen = new Map<number, number>();
  let wrongDone = false;
  let errorDone = false;
  const commands: LiveMeasureCommand[] = [];
  let ended = false;

  const transport: LiveTransport = {
    hello: async () => HELLO,
    request: async (msg) => {
      commands.push(msg);
      const n = (seen.get(msg.patchId) ?? 0) + 1;
      seen.set(msg.patchId, n);
      if (opts.errorOnce && !errorDone) {
        errorDone = true;
        return { type: 'error', patchId: msg.patchId, requestId: msg.requestId, code: opts.errorOnce, message: 'injected' };
      }
      if (opts.wrongIdOnce && !wrongDone && msg.patchId === 3) {
        wrongDone = true;
        return { ...reading(msg, 0.3), patchId: msg.patchId - 1 };
      }
      const lin = msg.signal.map((s) => Math.pow(s, gamma));
      const cam = [0, 1, 2].map((j) => xt[j][0] * lin[0] + xt[j][1] * lin[1] + xt[j][2] * lin[2]);
      if (opts.subAdditive && msg.signal[0] === 1 && msg.signal[1] === 1 && msg.signal[2] === 1) {
        for (let k = 0; k < 3; k++) cam[k] *= opts.subAdditive[k];
      }
      // Camera signal per ms of exposure; white lands near 0.45 at ~4.5 ms, like a
      // bright display on a phone with a short usable exposure range.
      // The offset is a display black floor / stray light term: it scales with
      // exposure just like the signal, so it adds a constant rate per ms.
      const offset = opts.offset ?? 0;
      const resp = [0, 1, 2].map((k) =>
        k === opts.noChannel ? 0 : (msg.exposureMs / 10) * (gain * cam[k] + offset),
      ) as [number, number, number];
      const raw = Math.max(resp[0], resp[1], resp[2]);
      if (raw > 0.95) {
        return { ...reading(msg, 1), mean: [1, 1, 1], whiteClipPct: 12, flags: ['clipped'] };
      }
      const base = reading(msg, raw);
      // Same floor flag as CaptureEngine.kt: mean below 0.5% of RAW full scale.
      return { ...base, mean: resp, flags: raw < 0.005 ? ['near-floor'] : [] };
    },
    end: async () => {
      ended = true;
    },
  };
  return {
    transport,
    commands,
    get ended() {
      return ended;
    },
  };
}

function reading(msg: LiveMeasureCommand, raw: number): Extract<LiveReply, { type: 'reading' }> {
  return {
    type: 'reading',
    patchId: msg.patchId,
    requestId: msg.requestId,
    frames: msg.frames,
    exposureMs: msg.exposureMs,
    mean: [raw, raw, raw],
    stdErrorPct: 0.1,
    noisePct: 0.1,
    whiteClipPct: 0,
    flags: [],
    temperatureC: -1,
  };
}

async function run(transport: LiveTransport, extra: Partial<LiveSessionInput> = {}) {
  const shown: Array<[number, number, number]> = [];
  const logs: string[] = [];
  const result = await runLiveSession({
    transport,
    display: DISPLAY,
    targetId: 'srgb',
    showPatch: async (signal) => {
      shown.push(signal);
    },
    log: (l) => logs.push(l),
    settleMs: 0,
    ...extra,
  });
  return { result, shown, logs };
}

describe('live pattern', () => {
  it('has 15 grays, 8 ramps for each channel and a final drift white', () => {
    const p = buildLivePattern();
    expect(p).toHaveLength(40);
    expect(p.filter((x) => x.group === 'gray')).toHaveLength(16);
    expect(p.filter((x) => x.group === 'channel')).toHaveLength(24);
    expect(p[0]).toMatchObject({ r: 1, g: 1, b: 1 });
    expect(p[14]).toMatchObject({ r: 0, g: 0, b: 0 });
    expect(p[15]).toMatchObject({ r: 0.15, g: 0, b: 0 });
    expect(p[22]).toMatchObject({ r: 1, g: 0, b: 0 });
    expect(p[23]).toMatchObject({ r: 0, g: 0.15, b: 0 });
    expect(p[38]).toMatchObject({ r: 0, g: 0, b: 1 });
    expect(p[39].label).toMatch(/drift/);
    // The extra black-subtraction knots are present; the unreadable 2% knot is not.
    const grays = p.filter((x) => x.group === 'gray').map((x) => x.r);
    for (const v of [1, 0.9, 0.8, 0.75, 0.7, 0.6, 0.5, 0.4, 0.3, 0.25, 0.2, 0.15, 0.1, 0.05, 0]) expect(grays).toContain(v);
    expect(grays).not.toContain(0.02);
    // Every channel ramp has a 50% patch and a 100% patch.
    for (const ch of ['r', 'g', 'b'] as const) {
      expect(p.filter((x) => x.group === 'channel' && x[ch] === 0.5)).toHaveLength(1);
      expect(p.filter((x) => x.group === 'channel' && x[ch] === 1)).toHaveLength(1);
    }
  });
});

describe('runLiveSession', () => {
  it('measures every patch and reports a diagnostic with no accuracy claims', async () => {
    const phone = fakePhone();
    const { result, shown } = await run(phone.transport);
    expect(shown).toHaveLength(40);
    expect(phone.ended).toBe(true);
    expect(result.simulated).toBe(false);
    expect(result.level).toBe('C');
    expect(result.verdict).toBe('diagnostic');
    expect(result.preflight).toBeNull();
    expect(result.correction).toBeNull();
    expect(result.live?.readings).toHaveLength(40);
    expect(result.live?.device).toBe('Google Pixel 7a');
    expect(result.phone.name).toBe('Google Pixel 7a');
    expect(result.diagnostic?.points).toHaveLength(15);
    expect(result.diagnostic?.measuredGamma).toBeCloseTo(2.2, 1);
    expect(result.diagnostic?.channelBalance.rg).toBeCloseTo(1, 2);
    expect(result.diagnostic?.channelBalance.bg).toBeCloseTo(1, 2);
    expect(result.diagnostic?.maxDevPct).toBeLessThan(4);
    expect(result.gates).toHaveLength(1);
    expect(result.gates[0].passed).toBeNull();
    expect(result.diagnostic?.additivity).not.toBeNull();
    expect(result.diagnostic?.additivity?.passed).toBe(true);
    expect(result.warnings.some((w) => /Additivity check failed/.test(w))).toBe(false);
  });

  it('warns when full white is below the sum of the full red, green and blue drives', async () => {
    // OLED-like power limiting: full white gives only 93 % / 92 % / 96.5 %.
    const phone = fakePhone({ subAdditive: [0.93, 0.92, 0.965] });
    const { result, logs } = await run(phone.transport);
    const warning = result.warnings.find((w) => /Additivity check failed/.test(w));
    expect(warning).toBeDefined();
    expect(warning).toMatch(/93\.0%/);
    expect(warning).toMatch(/92\.0%/);
    expect(warning).toMatch(/96\.5%/);
    expect(warning).toMatch(/8\.0%/);
    expect(logs.some((l) => /Additivity check: a\(white\) = 0\.9300\/0\.9200\/0\.9650/.test(l))).toBe(true);
  });

  it('channel balance is not biased by linear camera crosstalk', async () => {
    // Strong leakage: red light reaches all three camera channels, and so on.
    // The old white-normalised formula would report rg ~ 1.15 here.
    const phone = fakePhone({
      crosstalk: [
        [1.0, 0.35, 0.10],
        [0.20, 1.0, 0.15],
        [0.05, 0.12, 1.0],
      ],
    });
    const { result } = await run(phone.transport);
    expect(result.diagnostic!.channelBalance.rg).toBeCloseTo(1, 3);
    expect(result.diagnostic!.channelBalance.bg).toBeCloseTo(1, 3);
  });

  it('discards a late reply that carries an old request ID', async () => {
    let injected = false;
    let firstId = '';
    const phone = fakePhone();
    const transport: LiveTransport = {
      ...phone.transport,
      request: async (msg) => {
        if (!firstId) firstId = msg.requestId ?? '';
        if (!injected && msg.requestId && msg.requestId !== firstId && msg.patchId === 3) {
          injected = true;
          await phone.transport.request(msg);
          return {
            type: 'reading',
            patchId: msg.patchId,
            requestId: firstId,
            frames: msg.frames,
            exposureMs: msg.exposureMs,
            mean: [0.5, 0.5, 0.5],
            stdErrorPct: 0.1,
            noisePct: 0.1,
            whiteClipPct: 0,
            flags: [],
            temperatureC: -1,
          };
        }
        const reply = await phone.transport.request(msg);
        return { ...reply, requestId: reply.requestId ?? msg.requestId };
      },
    };
    const { result, logs } = await run(transport);
    expect(injected).toBe(true);
    expect(result.live!.rejected).toBe(1);
    expect(logs.some((l) => /late reply/.test(l))).toBe(true);
    expect(result.live!.readings).toHaveLength(40);
  });

  it('measures a separate tone curve for red, green and blue from their own ramps', async () => {
    const phone = fakePhone();
    const { result } = await run(phone.transport);
    const tone = result.diagnostic!.channelTone!;
    expect(tone).toHaveLength(3);
    expect(tone.map((t) => t.channel)).toEqual(['r', 'g', 'b']);
    for (const t of tone) {
      expect(t.reliable).toBe(true);
      expect(t.cameraChannel).toBe({ r: 0, g: 1, b: 2 }[t.channel]);
      expect(t.points).toHaveLength(8);
      expect(t.points[0]).toMatchObject({ signal: 0.15 });
      expect(t.points[t.points.length - 1]).toMatchObject({ signal: 1, rel: 1 });
      expect(t.gamma).toBeCloseTo(2.2, 1);
      const half = t.points.find((p) => p.signal === 0.5)!;
      expect(half.rel).toBeCloseTo(Math.pow(0.5, 2.2), 2);
    }
    expect(result.diagnostic!.channelTone![0].points[0].rel).toBeCloseTo(Math.pow(0.15, 2.2), 2);
  });

  it('marks a channel unreliable and warns when the camera sees no light from it', async () => {
    const phone = fakePhone({ noChannel: 2 });
    const { result } = await run(phone.transport);
    const tone = result.diagnostic!.channelTone!;
    expect(tone.find((t) => t.channel === 'r')!.reliable).toBe(true);
    expect(tone.find((t) => t.channel === 'g')!.reliable).toBe(true);
    expect(tone.find((t) => t.channel === 'b')!.reliable).toBe(false);
    expect(result.warnings.some((w) => /blue channel did not give a strong enough response/.test(w))).toBe(true);
  });

  it('stops instead of accepting a clipped white when even the shortest exposure clips', async () => {
    const phone = fakePhone({ gain: 2.5 });
    await expect(run(phone.transport)).rejects.toThrow(/clipped even at 4 ms/);
    expect(phone.ended).toBe(true);
  });

  it('stops after a bounded number of retries when the phone sends non-finite numbers', async () => {
    const phone = fakePhone();
    let calls = 0;
    const transport: LiveTransport = {
      ...phone.transport,
      request: async (msg) => {
        calls++;
        const reply = await phone.transport.request(msg);
        return reply.type === 'reading' ? { ...reply, mean: [Number.NaN, 0.2, 0.2] } : reply;
      },
    };
    await expect(run(transport)).rejects.toThrow(/invalid readings/);
    expect(calls).toBe(LIVE_LIMITS.maxRetries + 1);
    expect(phone.ended).toBe(true);
  });

  it('stops after a bounded number of retries when replies never carry the current request ID', async () => {
    // A missing ID, a stale ID and an unknown reply type must each run out of
    // retries instead of looping until the test or the session call limit.
    for (const mode of ['missing', 'stale', 'unknown-type'] as const) {
      const phone = fakePhone();
      let calls = 0;
      const transport: LiveTransport = {
        ...phone.transport,
        request: async (msg) => {
          calls++;
          if (mode === 'unknown-type') return { type: 'surprise', patchId: msg.patchId, requestId: msg.requestId } as never;
          const base = reading(msg, 0.4);
          if (mode === 'missing') {
            const { requestId: _omitted, ...noId } = base;
            return noId as LiveReply;
          }
          return { ...base, requestId: 'stale-id-from-an-earlier-attempt' };
        },
      };
      await expect(run(transport)).rejects.toThrow(/after \d+ attempts/);
      expect(calls).toBe(LIVE_LIMITS.maxRetries + 1);
      expect(phone.ended).toBe(true);
    }
  });

  it('accepts a dark patch at the maximum exposure as near-floor and leaves it out of the tone curve', async () => {
    const phone = fakePhone({ gain: 0.05 });
    const { result } = await run(phone.transport);
    const dark = result.live!.readings.find((r) => r.label === 'Gray 5%')!;
    expect(dark.exposureMs).toBeCloseTo(LIVE_LIMITS.maxExposureMs, 5);
    expect(dark.flags).toContain('near-floor');
    expect(result.diagnostic!.points.some((p) => p.signal === 0.05)).toBe(false);
    expect(result.diagnostic!.points).toHaveLength(14);
  });

  it('subtracts a display black floor before computing the gray curve and gamma', async () => {
    const phone = fakePhone({ offset: 0.03, gamma: 2.2 });
    const { result } = await run(phone.transport);
    const diag = result.diagnostic!;
    expect(diag.measuredGamma).toBeCloseTo(2.2, 2);
    expect(diag.points.find((p) => p.signal === 0)!.rel).toBeCloseTo(0, 6);
    expect(diag.points.find((p) => p.signal === 0.5)!.rel).toBeCloseTo(Math.pow(0.5, 2.2), 3);
    expect(result.live!.driftPct).toBeLessThan(0.5);
    const blackSub = result.live!.log.some((l) => /Additivity check/.test(l.text));
    expect(blackSub).toBe(true);
    // And the profile built from it reproduces the true power law without the offset lift.
    const { buildLevelCProfile, grayResponse } = await import('./profile');
    const profile = buildLevelCProfile(result)!;
    expect(grayResponse(profile, 0.5)).toBeCloseTo(Math.pow(0.5, 2.2), 3);
    expect(grayResponse(profile, 0.1)).toBeCloseTo(Math.pow(0.1, 2.2), 3);
  });

  it('refuses a hello with a different bridge major version', async () => {
    const phone = fakePhone();
    const transport: LiveTransport = {
      ...phone.transport,
      hello: async () => ({ ...HELLO, bridgeVersion: '2.0.0' }),
    };
    await expect(run(transport)).rejects.toThrow(/bridge version 2\.0\.0/);
    expect(phone.ended).toBe(false);
  });

  it('refuses a phone whose CFA pattern Vincent cannot analyse', async () => {
    const phone = fakePhone();
    const transport: LiveTransport = {
      ...phone.transport,
      hello: async () => ({ ...HELLO, capabilities: { ...HELLO.capabilities, cfa: 'YUV422' } }),
    };
    await expect(run(transport)).rejects.toThrow(/Bayer RAW sensors/);
  });

  it('lowers the exposure when a patch clips and keeps every accepted peak in range', async () => {
    const phone = fakePhone({ gain: 2.2 });
    const { result, logs } = await run(phone.transport);
    expect(phone.commands.length).toBeGreaterThan(15);
    expect(logs.some((l) => /clipped/.test(l))).toBe(true);
    for (const r of result.live!.readings) {
      const peak = Math.max(...r.mean);
      expect(peak).toBeLessThanOrEqual(1);
      expect(r.exposureMs).toBeGreaterThanOrEqual(LIVE_LIMITS.minExposureMs);
      expect(r.exposureMs).toBeLessThanOrEqual(LIVE_LIMITS.maxExposureMs);
      expect(r.flags).not.toContain('clipped');
    }
    expect(result.live!.rejected).toBe(0);
  });

  it('raises the exposure when a dark patch is near the floor', async () => {
    const phone = fakePhone({ gain: 0.05 });
    const { result } = await run(phone.transport);
    const dark = result.live!.readings.find((r) => r.label === 'Gray 5%')!;
    expect(dark.exposureMs).toBeCloseTo(LIVE_LIMITS.maxExposureMs, 5);
  });

  it('discards a reading with the wrong patch ID and asks again', async () => {
    const phone = fakePhone({ wrongIdOnce: true });
    const { result, logs } = await run(phone.transport);
    expect(result.live!.rejected).toBe(1);
    expect(result.rejectedReadings).toBe(1);
    expect(logs.some((l) => /Wrong patch ID/.test(l))).toBe(true);
    expect(result.live!.readings).toHaveLength(40);
    expect(result.warnings.some((w) => /discarded/.test(w))).toBe(true);
  });

  it('retries a short camera error, then succeeds', async () => {
    const phone = fakePhone({ errorOnce: 'FRAME_FAILED' });
    const { result } = await run(phone.transport);
    expect(result.live!.readings).toHaveLength(40);
  });

  it('stops and names the cause when the camera reports a read-back mismatch', async () => {
    const phone = fakePhone({ errorOnce: 'READBACK_MISMATCH' });
    await expect(run(phone.transport)).rejects.toThrow(/READBACK_MISMATCH/);
    expect(phone.ended).toBe(true);
  });

  it('refuses a diagnostic when the white patch is at the camera floor', async () => {
    const phone = fakePhone({ gain: 0.0001 });
    await expect(run(phone.transport)).rejects.toThrow(/almost no light/);
    expect(phone.ended).toBe(true);
  });

  it('refuses a phone without RAW and manual sensor control', async () => {
    const phone = fakePhone();
    const transport: LiveTransport = {
      ...phone.transport,
      hello: async () => ({ ...HELLO, capabilities: { ...HELLO.capabilities, rawSupported: false } }),
    };
    await expect(run(transport)).rejects.toThrow(/RAW_SENSOR and MANUAL_SENSOR/);
  });

  it('refuses a failed handshake', async () => {
    const phone = fakePhone();
    const transport: LiveTransport = { ...phone.transport, hello: async () => ({ type: 'hello', ok: false }) };
    await expect(run(transport)).rejects.toThrow(/did not answer/);
  });

  it('stops at the next patch when the session is cancelled', async () => {
    const phone = fakePhone();
    const ctrl = new AbortController();
    const logs: string[] = [];
    await expect(
      runLiveSession({
        transport: phone.transport,
        display: DISPLAY,
        targetId: 'srgb',
        showPatch: async () => {},
        settleMs: 0,
        onProgress: (p) => {
          if (p.phase === 'measure' && p.index >= 2) ctrl.abort();
        },
        signal: ctrl.signal,
        log: (l) => logs.push(l),
      }),
    ).rejects.toThrow(/cancelled/);
    expect(phone.commands.length).toBeLessThan(15);
    expect(phone.ended).toBe(true);
  });
});
