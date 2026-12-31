import { describe, expect, it } from 'vitest';
import {
  CAPTURE_LIMITS,
  CONDITION_INFO,
  GOOD_CONDITIONS,
  MOBILE_TEST_PATTERN,
  ReadingCollector,
  VirtualRawCamera,
  activeConditions,
  cameraFor,
  chooseExposureMs,
  decodeLine,
  encodeLine,
  runPreflight,
  toReadingMessage,
  type SimConditions,
} from './capture';
import { VIRTUAL_PHONES } from './simulator';

const withFault = (patch: Partial<SimConditions>): SimConditions => ({ ...GOOD_CONDITIONS, ...patch });
const pixel = VIRTUAL_PHONES[0];
const galaxy = VIRTUAL_PHONES[1];

describe('device capability report', () => {
  it('accepts a RAW-capable phone with manual control', () => {
    const cam = new VirtualRawCamera(pixel, GOOD_CONDITIONS);
    const caps = cam.capabilityReport();
    expect(caps.rawSupported).toBe(true);
    expect(caps.manualSensor).toBe(true);
    expect(caps.rawBitDepth).toBe(12);
    expect(caps.cfa).toBe('RGGB');
    expect(caps.hardwareLevel).toBe('LEVEL_3');
    const report = runPreflight(cam);
    expect(report.checks.find((c) => c.id === 'capability')?.status).toBe('pass');
  });

  it('rejects a phone without RAW and manual control, with cause and action', () => {
    const cam = new VirtualRawCamera(pixel, withFault({ noRaw: true }));
    const caps = cam.capabilityReport();
    expect(caps.rawSupported).toBe(false);
    expect(caps.manualSensor).toBe(false);
    const check = runPreflight(cam).checks.find((c) => c.id === 'capability')!;
    expect(check.status).toBe('fail');
    expect(check.cause).toMatch(/RAW_SENSOR/);
    expect(check.action).toMatch(/RAW and MANUAL_SENSOR/);
  });
});

describe('settings read-back', () => {
  it('passes when every applied setting equals the request', () => {
    const cam = new VirtualRawCamera(pixel, GOOD_CONDITIONS);
    const rb = cam.readback(cam.requestedSettings());
    expect(rb.ok).toBe(true);
    expect(rb.mismatches).toBe(0);
    expect(rb.rows.find((r) => r.key === 'exposureMs')).toMatchObject({ requested: '100.0 ms', applied: '100.0 ms', ok: true });
    // Lens shading is recorded, not controlled.
    expect(rb.rows.find((r) => r.key === 'lensShading')?.info).toBe(true);
  });

  it('fails when the camera drops the locked exposure', () => {
    const cam = new VirtualRawCamera(pixel, withFault({ aeDrift: true }));
    const rb = cam.readback(cam.requestedSettings());
    expect(rb.ok).toBe(false);
    const exp = rb.rows.find((r) => r.key === 'exposureMs')!;
    expect(exp.requested).toBe('100.0 ms');
    expect(exp.applied).toBe('4.2 ms');
    expect(exp.ok).toBe(false);
    const check = runPreflight(cam).checks.find((c) => c.id === 'readback')!;
    expect(check.status).toBe('fail');
    expect(check.cause).toMatch(/Exposure time: requested 100\.0 ms, camera applied 4\.2 ms/);
    expect(check.action).toMatch(/Close other apps/);
  });
});

describe('dark frames', () => {
  it('reports black level, noise floor and drift inside limits', () => {
    const cam = new VirtualRawCamera(pixel, GOOD_CONDITIONS);
    const d = cam.darkFrames();
    expect(d.frames).toBe(CAPTURE_LIMITS.darkFrames);
    expect(d.fullScaleLsbs).toBe(4095);
    expect(d.blackLevelLsbs[1]).toBeGreaterThan(64);
    expect(d.blackLevelLsbs[1]).toBeLessThan(70);
    expect(d.noiseFloorLsbs).toBeGreaterThan(0);
    expect(d.noiseFloorPct).toBeLessThan(CAPTURE_LIMITS.noiseFloorPct);
    expect(d.frameDriftLsbs).toBeLessThanOrEqual(CAPTURE_LIMITS.darkLevelDriftLsbs);
    expect(d.ok).toBe(true);
  });

  it('is deterministic for the same seed', () => {
    const a = new VirtualRawCamera(pixel, GOOD_CONDITIONS, 1234).darkFrames();
    const b = new VirtualRawCamera(pixel, GOOD_CONDITIONS, 1234).darkFrames();
    expect(a).toEqual(b);
  });
});

describe('flicker analysis', () => {
  it('passes when there is no periodic modulation', () => {
    const fl = new VirtualRawCamera(pixel, GOOD_CONDITIONS).analyzeFlicker();
    expect(fl.detected).toBe(false);
    expect(fl.ok).toBe(true);
    expect(fl.band).toHaveLength(0);
  });

  it('detects strong PWM and fails with a cause and action', () => {
    const cam = new VirtualRawCamera(pixel, withFault({ pwm: true }));
    const fl = cam.analyzeFlicker();
    expect(fl.detected).toBe(true);
    expect(fl.hz).toBe(240);
    expect(fl.modulationPct).toBeCloseTo(38.2, 1);
    expect(fl.residualPct).toBeGreaterThan(CAPTURE_LIMITS.flickerResidualPct);
    expect(fl.ok).toBe(false);
    expect(fl.band).toHaveLength(48);
    const check = runPreflight(cam).checks.find((c) => c.id === 'flicker')!;
    expect(check.status).toBe('fail');
    expect(check.cause).toBeTruthy();
    expect(check.action).toMatch(/strobing/);
  });

  it('a whole number of PWM cycles leaves only the unsynchronised part', () => {
    const fl = new VirtualRawCamera(pixel, withFault({ pwm: true })).analyzeFlicker(50); // 240 Hz × 50 ms = 12 cycles
    const expected = 38.2 * 0.035;
    expect(fl.residualPct).toBeCloseTo(expected, 1);
  });
});

describe('linearity sweep', () => {
  it('passes for a linear sensor', () => {
    const lin = new VirtualRawCamera(pixel, GOOD_CONDITIONS).linearitySweep();
    expect(lin.points).toHaveLength(8);
    expect(lin.points[0].exposureMs).toBe(8);
    expect(lin.points[7].exposureMs).toBe(100);
    expect(lin.residualPct).toBeLessThan(CAPTURE_LIMITS.linearityPct);
    expect(lin.ok).toBe(true);
    // Signal rises with exposure.
    expect(lin.points[7].signal).toBeGreaterThan(lin.points[0].signal * 8);
  });

  it('fails for a non-linear sensor', () => {
    const cam = new VirtualRawCamera(pixel, withFault({ nonlinear: true }));
    const lin = cam.linearitySweep();
    expect(lin.residualPct).toBeGreaterThan(1);
    expect(lin.ok).toBe(false);
    const check = runPreflight(cam).checks.find((c) => c.id === 'linearity')!;
    expect(check.status).toBe('fail');
    expect(check.cause).toMatch(/not linear/);
    expect(check.action).toMatch(/base ISO/);
  });

  it('galaxy has a higher but still passing residual', () => {
    const p = new VirtualRawCamera(pixel, GOOD_CONDITIONS).linearitySweep().residualPct;
    const g = new VirtualRawCamera(galaxy, GOOD_CONDITIONS).linearitySweep().residualPct;
    expect(g).toBeGreaterThan(p);
    expect(g).toBeLessThan(CAPTURE_LIMITS.linearityPct);
  });
});

describe('placement and light', () => {
  it('passes when centered in a dark room', () => {
    const pl = new VirtualRawCamera(pixel, GOOD_CONDITIONS).checkPlacement();
    expect(pl.ok).toBe(true);
    expect(pl.darkRoom).toBe(true);
    expect(pl.aligned).toBe(true);
    expect(pl.centerOffsetPct).toBeLessThanOrEqual(CAPTURE_LIMITS.centerOffsetPct);
    expect(pl.tiltDeg).toBeLessThanOrEqual(CAPTURE_LIMITS.tiltDeg);
    expect(pl.coveragePct).toBeGreaterThanOrEqual(CAPTURE_LIMITS.coveragePct);
  });

  it('fails off-center and names the framing action', () => {
    const cam = new VirtualRawCamera(pixel, withFault({ offCenter: true }));
    const pl = cam.checkPlacement();
    expect(pl.aligned).toBe(false);
    expect(pl.ok).toBe(false);
    const check = runPreflight(cam).checks.find((c) => c.id === 'placement')!;
    expect(check.status).toBe('fail');
    expect(check.cause).toMatch(/off center/);
    expect(check.action).toMatch(/inside the guide/);
  });

  it('fails in a bright room and names the light action', () => {
    const cam = new VirtualRawCamera(pixel, withFault({ brightRoom: true }));
    const pl = cam.checkPlacement();
    expect(pl.darkRoom).toBe(false);
    expect(pl.ambientLux).toBe(214);
    const check = runPreflight(cam).checks.find((c) => c.id === 'placement')!;
    expect(check.status).toBe('fail');
    expect(check.cause).toMatch(/214 lux/);
    expect(check.action).toMatch(/Dim the room/);
  });

  it('combines both causes when framing and light fail together', () => {
    const cam = new VirtualRawCamera(pixel, withFault({ brightRoom: true, offCenter: true }));
    const check = runPreflight(cam).checks.find((c) => c.id === 'placement')!;
    expect(check.cause).toMatch(/off center/);
    expect(check.cause).toMatch(/214 lux/);
    expect(check.action).toMatch(/guide/);
    expect(check.action).toMatch(/curtains/);
  });
});

describe('preflight report', () => {
  it('has six passing checks for a clean phone', () => {
    const report = runPreflight(new VirtualRawCamera(pixel, GOOD_CONDITIONS), new Date('2026-12-27T12:00:00Z'));
    expect(report.checks.map((c) => c.id)).toEqual(['capability', 'readback', 'dark', 'flicker', 'linearity', 'placement']);
    expect(report.ok).toBe(true);
    expect(report.checks.every((c) => c.status === 'pass' && !c.cause)).toBe(true);
    expect(report.at).toBe('2026-12-27T12:00:00.000Z');
    expect(report.phoneId).toBe(pixel.id);
  });

  it('every failure names a cause and a next action', () => {
    // staleId is a link fault: it is covered by the protocol tests, not by preflight.
    const keys = CONDITION_INFO.map((c) => c.key).filter((k) => k !== 'staleId');
    for (const key of keys) {
      const report = runPreflight(new VirtualRawCamera(pixel, withFault({ [key]: true })));
      expect(report.ok).toBe(false);
      const failed = report.checks.filter((c) => c.status === 'fail');
      expect(failed.length).toBeGreaterThan(0);
      for (const f of failed) {
        expect(f.cause, `${key}/${f.id} cause`).toBeTruthy();
        expect(f.action, `${key}/${f.id} action`).toBeTruthy();
      }
    }
  });

  it('reports active fault conditions by name', () => {
    expect(activeConditions(GOOD_CONDITIONS)).toEqual([]);
    expect(activeConditions(withFault({ pwm: true, offCenter: true }))).toEqual(['pwm', 'offCenter']);
  });

  it('both virtual phones pass the clean preflight', () => {
    for (const phone of VIRTUAL_PHONES) {
      const report = runPreflight(new VirtualRawCamera(phone, GOOD_CONDITIONS));
      expect(report.ok, phone.name).toBe(true);
    }
  });
});

describe('RAW patch capture', () => {
  it('builds a 31-patch pattern with unique IDs inside the signal range', () => {
    expect(MOBILE_TEST_PATTERN).toHaveLength(31);
    const ids = new Set(MOBILE_TEST_PATTERN.map((p) => p.id));
    expect(ids.size).toBe(31);
    for (const p of MOBILE_TEST_PATTERN) {
      for (const v of [p.r, p.g, p.b]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
    expect(MOBILE_TEST_PATTERN[0].label).toBe('Gray 0%');
    expect(MOBILE_TEST_PATTERN.some((p) => p.label === 'Gray 100%')).toBe(true);
    expect(MOBILE_TEST_PATTERN.filter((p) => p.group === 'ramp')).toHaveLength(12);
    expect(MOBILE_TEST_PATTERN.filter((p) => p.group === 'color')).toHaveLength(8);
  });

  it('chooses a shorter exposure for bright patches within limits', () => {
    const white = chooseExposureMs([0.8, 0.8, 0.8]);
    const dark = chooseExposureMs([0.004, 0.004, 0.004]);
    expect(white).toBeLessThan(dark);
    expect(white).toBeGreaterThanOrEqual(CAPTURE_LIMITS.minExposureMs);
    expect(dark).toBeLessThanOrEqual(CAPTURE_LIMITS.maxExposureMs);
    expect(white).toBeCloseTo(68.5, 0);
  });

  it('returns a trimmed mean with a small standard error for a mid gray patch', () => {
    const cam = new VirtualRawCamera(pixel, GOOD_CONDITIONS);
    const gray = MOBILE_TEST_PATTERN.find((p) => p.label === 'Gray 50%')!;
    const r = cam.capturePatch(gray);
    expect(r.patchId).toBe(gray.id);
    expect(r.frames).toBe(CAPTURE_LIMITS.framesPerPatch);
    expect(r.accepted).toBe(true);
    expect(r.flags).not.toContain('clipped');
    expect(Math.max(...r.mean)).toBeGreaterThan(0.1);
    expect(Math.max(...r.mean)).toBeLessThan(0.85);
    expect(r.stdErrorPct).toBeLessThan(1);
    expect(r.whiteClipPct).toBeLessThan(CAPTURE_LIMITS.whiteClipPct);
  });

  it('flags a near-black patch below the instrument floor', () => {
    const cam = new VirtualRawCamera(pixel, GOOD_CONDITIONS);
    const black = MOBILE_TEST_PATTERN[0];
    const r = cam.capturePatch(black);
    expect(r.flags).toContain('near-floor');
    expect(r.accepted).toBe(true);
    expect(Math.max(...r.mean)).toBeLessThan(0.005);
  });

  it('rejects a clipped frame and gives the exposure action', () => {
    const cam = new VirtualRawCamera(pixel, GOOD_CONDITIONS);
    const white = MOBILE_TEST_PATTERN.find((p) => p.label === 'Gray 100%')!;
    const r = cam.capturePatch(white, { exposureMs: 400 });
    expect(r.accepted).toBe(false);
    expect(r.flags).toContain('clipped');
    expect(r.whiteClipPct).toBeGreaterThan(50);
    expect(r.rejectReason).toMatch(/Shorten the exposure/);
  });

  it('is reproducible for the same seed and sequence', () => {
    const run = () => {
      const cam = new VirtualRawCamera(pixel, GOOD_CONDITIONS, 42);
      return MOBILE_TEST_PATTERN.slice(0, 6).map((p) => cam.capturePatch(p));
    };
    expect(run()).toEqual(run());
  });

  it('sensor temperature rises while capturing', () => {
    const cam = new VirtualRawCamera(pixel, GOOD_CONDITIONS);
    const t0 = cam.temperatureC;
    const readings = MOBILE_TEST_PATTERN.slice(0, 5).map((p) => cam.capturePatch(p));
    expect(cam.temperatureC).toBeGreaterThan(t0);
    expect(readings[4].temperatureC).toBeGreaterThan(readings[0].temperatureC);
  });

  it('works for every patch of the pattern', () => {
    const cam = new VirtualRawCamera(galaxy, GOOD_CONDITIONS);
    const readings = MOBILE_TEST_PATTERN.map((p) => cam.capturePatch(p));
    expect(readings.every((r) => r.accepted)).toBe(true);
    expect(readings.every((r) => Number.isFinite(r.stdErrorPct))).toBe(true);
    expect(Math.max(...readings.flatMap((r) => r.mean))).toBeLessThan(0.98);
  });
});

describe('link protocol and patch IDs', () => {
  it('round-trips messages as one JSON line', () => {
    const msg = { type: 'measure' as const, patchId: 7, label: 'Gray 40%', signal: [0.13, 0.13, 0.13] as [number, number, number] };
    const line = encodeLine(msg);
    expect(line.endsWith('\n')).toBe(true);
    expect(decodeLine(line)).toEqual(msg);
  });

  it('rejects garbage and messages with the wrong shape', () => {
    expect(decodeLine('not json')).toBeNull();
    expect(decodeLine('{"type":"reading","patchId":1}')).toBeNull();
    expect(decodeLine('{"type":"measure","patchId":"1","label":"x","signal":[1,1,1]}')).toBeNull();
    expect(decodeLine('{"type":"unknown"}')).toBeNull();
    expect(decodeLine('[]')).toBeNull();
  });

  it('discards a reading with the wrong patch ID', () => {
    const collector = new ReadingCollector();
    collector.start(Date.now());
    collector.expect(12);
    const r = new VirtualRawCamera(pixel, GOOD_CONDITIONS).capturePatch(MOBILE_TEST_PATTERN[12]);
    const stale = { ...toReadingMessage(r), patchId: 11 };
    const res = collector.submit(stale);
    expect(res.accepted).toBe(false);
    expect(res.reason).toMatch(/Wrong patch ID: 11 arrived for patch 12/);
    expect(collector.readings.size).toBe(0);
    expect(collector.log[0].kind).toBe('discarded');
  });

  it('accepts the correct reading and discards a duplicate', () => {
    const collector = new ReadingCollector();
    collector.start(Date.now());
    collector.expect(3);
    const msg = toReadingMessage(new VirtualRawCamera(pixel, GOOD_CONDITIONS).capturePatch(MOBILE_TEST_PATTERN[3]));
    expect(collector.submit(msg).accepted).toBe(true);
    const dup = collector.submit(msg);
    expect(dup.accepted).toBe(false);
    expect(dup.reason).toMatch(/Duplicate/);
    expect(collector.readings.get(3)).toEqual(msg);
  });

  it('discards camera errors with their code', () => {
    const collector = new ReadingCollector();
    collector.start(Date.now());
    collector.expect(1);
    const res = collector.submit({ type: 'error', patchId: 1, code: 'CAMERA_IN_USE', message: 'Camera is held by another app' });
    expect(res.accepted).toBe(false);
    expect(res.reason).toMatch(/CAMERA_IN_USE/);
    expect(collector.log[0].kind).toBe('error');
  });

  it('a simulated late reading is discarded, then the retake is accepted', () => {
    const cam = cameraFor(pixel.id, withFault({ staleId: true }));
    const collector = new ReadingCollector();
    collector.start(Date.now());
    const patch = MOBILE_TEST_PATTERN[5];
    collector.expect(patch.id);
    const first = cam.capturePatch(patch);
    expect(collector.submit({ ...toReadingMessage(first), patchId: patch.id - 1 }).accepted).toBe(false);
    const retake = cam.capturePatch(patch);
    expect(collector.submit(toReadingMessage(retake)).accepted).toBe(true);
    expect(collector.readings.has(patch.id)).toBe(true);
    expect(collector.log.map((l) => l.kind)).toEqual(['discarded', 'accepted']);
  });

  it('a reading when no patch is active is discarded', () => {
    const collector = new ReadingCollector();
    collector.start(Date.now());
    const msg = toReadingMessage(new VirtualRawCamera(pixel, GOOD_CONDITIONS).capturePatch(MOBILE_TEST_PATTERN[1]));
    const res = collector.submit(msg);
    expect(res.accepted).toBe(false);
    expect(res.reason).toMatch(/No patch is active/);
  });
});
