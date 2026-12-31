/**
 * Live phone session (Level C diagnostic) over the Wi-Fi / hotspot link.
 *
 * The PC shows patches full screen on the display under test. For each patch
 * the PC asks the phone app to measure it with its RAW camera. The phone
 * answers with raw camera signal and a patch ID. The PC checks the patch ID,
 * adapts the exposure, and computes the tone diagnostic relative to the
 * display native white.
 *
 * Honest limits of Level C (blueprint sections 1 and 2):
 *  - No ΔE, no cd/m², no white point, no gamut. A Level C profile (measured
 *    tone and channel balance) can be exported from the report (see profile.ts).
 *  - The phone returns camera signal only. It never estimates color.
 *  - A reading with the wrong patch ID is discarded, never averaged in.
 *
 * Link: newline-delimited JSON over TCP port 8787. The phone app listens on all
 * interfaces; the PC finds it on the local Wi-Fi network or the phone's mobile
 * hotspot (UDP discovery on port 8788, with a local subnet probe as fallback) or
 * connects to the address shown in the phone app. No USB cable or phone settings
 * are needed. The phone sends a hello line first.
 */
import { srgbToLinear } from './color';
import {
  ADDITIVITY_LIMIT_PCT,
  MAX_WHITE_DRIFT_PCT,
  SOFTWARE,
  TRUST_NAMES,
  additivityFromFullDrives,
  type ChannelKey,
  type ChannelTone,
  type DiagnosticResult,
  type SessionResult,
} from './session';
import { TARGETS, type TargetSpec } from './targets';

export const LINK_PORT = 8787;

export const LIVE_LIMITS = {
  /** Exposure aims to put the brightest channel near this part of RAW full scale. */
  targetPeak: 0.45,
  minExposureMs: 4,
  maxExposureMs: 250,
  startExposureMs: 40,
  framesPerPatch: 8,
  settleMs: 320,
  maxRetries: 4,
  maxNoisePct: 2.0,
  maxDriftPct: MAX_WHITE_DRIFT_PCT,
  /** Full-drive additivity: full white must be 1 ± this percentage of R + G + B. */
  additivityLimitPct: ADDITIVITY_LIMIT_PCT,
} as const;

/* ------------------------------------------------------------------ */
/* Wire types                                                           */
/* ------------------------------------------------------------------ */

export interface LiveCaps {
  phoneName?: string;
  manufacturer?: string;
  model?: string;
  osBuild?: string;
  sdk?: number;
  cameraId?: string | null;
  rawSupported?: boolean;
  manualSensor?: boolean;
  hardwareLevel?: string;
  cfa?: string;
  rawSizes?: string[];
  whiteLevel?: number;
  isoRange?: [number, number];
  exposureRangeMs?: [number, number];
  lens?: string;
  ois?: boolean;
  flashPresent?: boolean;
  activeArray?: string;
  /** Camera2 factory colour matrices (CameraCharacteristics SENSOR_*), when published. */
  colourMatrices?: unknown;
}

export interface LiveHello {
  type: string;
  ok: boolean;
  device?: string;
  sdk?: number;
  bridgeVersion?: string;
  /** Phone IPv4 addresses on the local network / hotspot, when reported. */
  addresses?: string[];
  capabilities?: LiveCaps;
}

export interface LiveReading {
  type: 'reading';
  patchId: number;
  /** Echo of the command's request ID. Used to discard late replies from an earlier attempt. */
  requestId?: string;
  frames: number;
  exposureMs: number;
  mean: [number, number, number];
  stdErrorPct: number;
  /** Frame-to-frame noise as a percent of RAW full scale. */
  noisePct?: number;
  whiteClipPct: number;
  flags: string[];
  temperatureC: number;
}

export interface LiveError {
  type: 'error';
  patchId: number;
  requestId?: string;
  code: string;
  message: string;
}

export type LiveReply = LiveReading | LiveError;

export interface LiveMeasureCommand {
  type: 'measure';
  patchId: number;
  /** Unique ID for this attempt. The phone must echo it in the reply. */
  requestId: string;
  label: string;
  signal: [number, number, number];
  exposureMs: number;
  frames: number;
  /** 1-based position of this patch in the session, for phone progress. */
  index?: number;
  total?: number;
}

export interface LiveTransport {
  /** Handshake with the phone. Throws with a plain message on failure. */
  hello: () => Promise<LiveHello>;
  /** Send one measure command and resolve with the matching reading or error. */
  request: (msg: LiveMeasureCommand) => Promise<LiveReply>;
  /** Tell the phone the session is over. */
  end: () => Promise<void>;
}

/* ------------------------------------------------------------------ */
/* PC side objects (as returned by the Electron shell)                  */
/* ------------------------------------------------------------------ */

export interface LiveDisplay {
  id: number;
  label: string;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  scaleFactor: number;
  rotation: number;
  refreshRate: number;
  colorDepth: number;
  primary: boolean;
}

export interface LinkStatus {
  connected: boolean;
  hello: LiveHello | null;
  port: number;
  /** Address of the connected phone (or the last one used), when known. */
  host?: string | null;
  logFile?: string;
}

export interface WifiSetupResult {
  ok: boolean;
  /** Phone address that was found and connected, for example 192.168.1.23. */
  host?: string;
  hello?: LiveHello;
  error?: string;
}

export interface LinkConnectResult {
  ok: boolean;
  hello?: LiveHello;
  host?: string;
  error?: string;
}

/** Everything a live session keeps for the report: what was read, and how. */
export interface LiveProof {
  transport: 'wifi-lan';
  bridgeVersion: string;
  device: string;
  sdk: number;
  cameraId: string;
  hardwareLevel: string;
  rawFormat: string;
  exposureRangeMs: [number, number];
  isoRange: [number, number];
  lens: string;
  readings: Array<{
    patchId: number;
    label: string;
    signal: [number, number, number];
    exposureMs: number;
    frames: number;
    mean: [number, number, number];
    stdErrorPct: number;
    noisePct?: number;
    whiteClipPct: number;
    flags: string[];
  }>;
  meanNoisePct: number;
  maxNoisePct: number;
  driftPct: number;
  rejected: number;
  durationMs: number;
  log: Array<{ atMs: number; text: string }>;
}

/* ------------------------------------------------------------------ */
/* Pattern                                                              */
/* ------------------------------------------------------------------ */

export interface LivePatch {
  id: number;
  label: string;
  group: 'gray' | 'channel';
  r: number;
  g: number;
  b: number;
}

/**
 * Gray drive levels from white to black. The extra knots (80, 70, 25 and 15 %)
 * give the black-subtracted tone curve more shape information where a power
 * law is least reliable. A 2 % patch is deliberately not shown: at the usable
 * exposure ceiling its light is below the camera noise floor, and a guestimated
 * point would be worse than no point.
 */
export const LIVE_GRAY_VALUES = [1, 0.9, 0.8, 0.75, 0.7, 0.6, 0.5, 0.4, 0.3, 0.25, 0.2, 0.15, 0.1, 0.05, 0] as const;
const GRAY_VALUES: readonly number[] = LIVE_GRAY_VALUES;

/** Drive levels shown for each channel (red, green, blue) to measure per-channel tone. */
export const LIVE_CHANNEL_LEVELS = [0.15, 0.3, 0.45, 0.5, 0.6, 0.75, 0.9, 1] as const;

const CHANNEL_CHOICES: Array<{ key: ChannelKey; cam: number; name: string }> = [
  { key: 'r', cam: 0, name: 'Red' },
  { key: 'g', cam: 1, name: 'Green' },
  { key: 'b', cam: 2, name: 'Blue' },
];

/** Bayer patterns that FrameStats and this solver can analyse. */
const SUPPORTED_CFA = new Set(['RGGB', 'GRBG', 'GBRG', 'BGGR']);
/** Bridge major version this PC app speaks. A different major may change the protocol. */
const BRIDGE_MAJOR = 1;

/**
 * Deterministic pattern shown on the PC during a live session: grays (white to
 * black), 8 drive levels for each of red, green and blue, then a final white
 * for the drift check.
 */
export function buildLivePattern(): LivePatch[] {
  const out: Array<Omit<LivePatch, 'id'>> = GRAY_VALUES.map((v) => ({
    label: `Gray ${Math.round(v * 100)}%`,
    group: 'gray' as const,
    r: v,
    g: v,
    b: v,
  }));
  for (const { key, name } of CHANNEL_CHOICES) {
    for (const v of LIVE_CHANNEL_LEVELS) {
      out.push({
        label: `${name} ${Math.round(v * 100)}%`,
        group: 'channel' as const,
        r: key === 'r' ? v : 0,
        g: key === 'g' ? v : 0,
        b: key === 'b' ? v : 0,
      });
    }
  }
  out.push({ label: 'White · drift check', group: 'gray', r: 1, g: 1, b: 1 });
  return out.map((p, id) => ({ ...p, id }));
}

/* ------------------------------------------------------------------ */
/* Progress                                                             */
/* ------------------------------------------------------------------ */

export interface LiveProgress {
  phase: 'prepare' | 'measure' | 'solve' | 'done';
  index: number;
  total: number;
  patch: LivePatch;
  exposureMs?: number;
  reading?: LiveReading;
  message?: string;
}

export interface LiveSessionInput {
  transport: LiveTransport;
  display: LiveDisplay;
  targetId: string;
  /** Show one patch on the display under test. */
  showPatch: (signal: [number, number, number], label: string) => Promise<void>;
  onProgress?: (p: LiveProgress) => void;
  log?: (line: string) => void;
  signal?: AbortSignal;
  /** Wait after a patch is shown, before the phone measures it. Defaults to LIVE_LIMITS.settleMs. */
  settleMs?: number;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round1 = (v: number) => Math.round(v * 10) / 10;
const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

function targetRel(target: TargetSpec, v: number): number {
  switch (target.curve) {
    case 'srgb':
      return srgbToLinear(v);
    case 'gamma':
      return Math.pow(clamp(v, 0, 1), target.gamma);
    case 'bt1886':
      return Math.pow(clamp(v, 0, 1), 2.4);
    case 'pq':
    case 'hlg':
      throw new Error(`${target.name} needs the HDR path, which is not part of this build. Pick an SDR target.`);
  }
}

function gammaTargetLabel(target: TargetSpec): string {
  if (target.curve === 'srgb') return 'sRGB piecewise (≈2.2)';
  if (target.curve === 'bt1886') return 'BT.1886 (γ 2.4)';
  return `gamma ${target.gamma}`;
}

function camLum(c: [number, number, number]): number {
  return 0.25 * c[0] + 0.6 * c[1] + 0.15 * c[2];
}

/** Camera signal per millisecond of exposure, per channel. Exposure is adapted per patch. */
function rate(r: LiveReading, ch: number): number {
  return r.mean[ch] / Math.max(r.exposureMs, 0.01);
}

function lumRate(r: LiveReading): number {
  const t = Math.max(r.exposureMs, 0.01);
  return camLum(r.mean) / t;
}

/**
 * Check a reading before it can enter the diagnostic. The phone is a separate
 * program over a socket (and older builds exist), so nothing it sends is
 * trusted until every number is finite and in range. Returns null when the
 * reading is usable, otherwise a short reason.
 */
function readingProblem(r: LiveReading): string | null {
  if (!Array.isArray(r.mean) || r.mean.length !== 3) return 'mean is not three values';
  for (let i = 0; i < 3; i++) {
    const v = r.mean[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return `mean[${i}] is not a finite number`;
    if (v < -1 || v > 2) return `mean[${i}] is outside the plausible range`;
  }
  if (typeof r.exposureMs !== 'number' || !Number.isFinite(r.exposureMs) || r.exposureMs <= 0 || r.exposureMs > 100000) {
    return 'exposureMs is not a positive finite number';
  }
  if (typeof r.frames !== 'number' || !Number.isInteger(r.frames) || r.frames < 1 || r.frames > 1000) {
    return 'frames is not a positive whole number';
  }
  if (typeof r.stdErrorPct !== 'number' || !Number.isFinite(r.stdErrorPct) || r.stdErrorPct < 0) {
    return 'stdErrorPct is not a finite non-negative number';
  }
  if (r.noisePct !== undefined) {
    if (typeof r.noisePct !== 'number' || !Number.isFinite(r.noisePct) || r.noisePct < 0) return 'noisePct is not a finite non-negative number';
  }
  if (typeof r.whiteClipPct !== 'number' || !Number.isFinite(r.whiteClipPct) || r.whiteClipPct < 0 || r.whiteClipPct > 100) {
    return 'whiteClipPct is not a percentage';
  }
  if (!Array.isArray(r.flags) || r.flags.some((f) => typeof f !== 'string')) return 'flags is not a list of strings';
  if (r.flags.length > 32) return 'flags has too many entries';
  if (typeof r.patchId !== 'number' || !Number.isInteger(r.patchId) || r.patchId < 0) return 'patchId is not a whole number';
  if (r.temperatureC !== undefined && (typeof r.temperatureC !== 'number' || !Number.isFinite(r.temperatureC))) {
    return 'temperatureC is not a finite number';
  }
  return null;
}

/**
 * Per-channel tone from the red, green and blue ramps. For each display channel
 * the camera channel with the strongest answer at full drive is used. The
 * response is normalised by exposure and by the full-drive reading, so the
 * camera's own gain and spectral sensitivity cancel out of the curve shape.
 * The black patch is subtracted. A channel is marked reliable only when its
 * full-drive patch was strong, unclipped and above the noise floor.
 */
function measureChannelTone(
  pattern: LivePatch[],
  readings: Map<number, LiveReading>,
  black: LiveReading,
  target: TargetSpec,
): ChannelTone[] {
  const out: ChannelTone[] = [];
  for (const { key } of CHANNEL_CHOICES) {
    const patches = pattern.filter((p) => p.group === 'channel' && p[key] > 0).sort((a, b) => a[key] - b[key]);
    const fullPatch = patches[patches.length - 1];
    const full = fullPatch ? readings.get(fullPatch.id) : undefined;
    const points: ChannelTone['points'] = [];
    if (!full) {
      out.push({ channel: key, cameraChannel: -1, reliable: false, points, gamma: 0 });
      continue;
    }
    let cam = 0;
    for (let k = 1; k < 3; k++) if (rate(full, k) > rate(full, cam)) cam = k;
    const fullRate = rate(full, cam);
    // A noisy black reading must never become a large part of the span.
    const blackRate = clamp(rate(black, cam), 0, 0.5 * Math.max(fullRate, 1e-12));
    const span = Math.max(fullRate - blackRate, 1e-12);
    let num = 0;
    let den = 0;
    let aboveFloor = 0;
    for (const p of patches) {
      const r = readings.get(p.id);
      if (!r) continue;
      // A patch that never left the camera floor is not a measurement of the
      // display at that drive level; leave it out instead of fitting a fake 0.
      if (r.flags.includes('near-floor') && p[key] < 1) continue;
      const v = p[key];
      const rel = clamp((rate(r, cam) - blackRate) / span, 0, 1.25);
      const tRel = targetRel(target, v);
      points.push({ signal: v, rel, targetRel: tRel, devPct: (rel - tRel) * 100 });
      if (v < 1 && rel > 0.004) aboveFloor++;
      if (v >= 0.1 && v < 1 && rel > 1e-6) {
        const lv = Math.log(v);
        num += lv * Math.log(rel);
        den += lv * lv;
      }
    }
    const gamma = den > 0 ? num / den : 0;
    const strong =
      !full.flags.includes('near-floor') && !full.flags.includes('clipped') && full.mean[cam] >= 0.01 && full.mean[cam] <= 0.9;
    const reliable = strong && points.length >= 4 && aboveFloor >= 3 && gamma > 0.5 && gamma < 4.5;
    out.push({ channel: key, cameraChannel: cam, reliable, points, gamma });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Session                                                              */
/* ------------------------------------------------------------------ */

export async function runLiveSession(input: LiveSessionInput): Promise<SessionResult> {
  const started = Date.now();
  const target = TARGETS.find((t) => t.id === input.targetId);
  if (!target) throw new Error('Target not found. Pick a target and start the session again.');
  if (target.hdr) throw new Error(`${target.name} needs the HDR path, which is not part of this build. Pick an SDR target.`);

  const logLines: Array<{ atMs: number; text: string }> = [];
  const log = (text: string) => {
    logLines.push({ atMs: Date.now() - started, text });
    input.log?.(text);
  };
  const checkAbort = () => {
    if (input.signal?.aborted) throw new Error('Session cancelled.');
  };
  const progress = (p: LiveProgress) => input.onProgress?.(p);

  const hello = await input.transport.hello();
  if (!hello?.ok) {
    throw new Error('The phone did not answer. Check that both devices are on the same Wi-Fi network (or the phone hotspot) and keep the phone app open.');
  }
  const bridgeVersion = typeof hello.bridgeVersion === 'string' ? hello.bridgeVersion.trim() : '';
  const bridgeMajor = bridgeVersion.split('.')[0];
  if (!/^\d+$/.test(bridgeMajor) || Number(bridgeMajor) !== BRIDGE_MAJOR) {
    throw new Error(
      `The phone app reports bridge version ${bridgeVersion || 'unknown'}, but this PC app needs bridge ${BRIDGE_MAJOR}.x. Install matching versions of the PC app and the Vincent Capture app on the phone.`,
    );
  }
  const caps = hello.capabilities ?? {};
  if (!caps.rawSupported || !caps.manualSensor) {
    throw new Error('The phone camera does not offer RAW_SENSOR and MANUAL_SENSOR. This phone cannot take meter readings.');
  }
  const cfa = String(caps.cfa ?? '').toUpperCase();
  if (!SUPPORTED_CFA.has(cfa)) {
    throw new Error(
      `The phone reports CFA pattern "${caps.cfa ?? 'unknown'}". Vincent can only analyse Bayer RAW sensors (RGGB, GRBG, GBRG or BGGR).`,
    );
  }
  const device = hello.device || caps.phoneName || 'Phone';
  log(`Phone: ${device} · camera ${caps.cameraId ?? '?'} · ${caps.hardwareLevel ?? '?'} · ${cfa} · bridge ${bridgeVersion}`);

  const pattern = buildLivePattern();
  const total = pattern.length;
  const driftPatchId = pattern[total - 1].id;
  const readings = new Map<number, LiveReading>();
  const proofReadings: LiveProof['readings'] = [];
  const settleMs = input.settleMs ?? LIVE_LIMITS.settleMs;
  let rejected = 0;
  let requestSeq = 0;
  let exposureMs: number = LIVE_LIMITS.startExposureMs;

  // Exposure prediction. Once the first white patch has been read, start every
  // later patch near the exposure its target tone predicts instead of carrying
  // the previous patch's exposure (black at the ceiling used to leave the first
  // channel ramp patches too dim). Channel ramps learn their own camera peak
  // rate from the first accepted point so camera crosstalk does not mislead.
  let whitePeakRate = 0; // camera peak signal per ms at full white
  const channelPeakRate: Array<number | null> = [null, null, null];
  const predictExposure = (patch: LivePatch): number => {
    const v = Math.max(patch.r, patch.g, patch.b);
    if (v <= 0) return LIVE_LIMITS.maxExposureMs;
    const tRel = targetRel(target, v);
    let ratePerMs: number;
    if (patch.group === 'gray') {
      ratePerMs = whitePeakRate * tRel;
    } else {
      const ch = patch.r > 0 ? 0 : patch.g > 0 ? 1 : 2;
      const learned = channelPeakRate[ch];
      ratePerMs = learned != null ? learned * tRel : whitePeakRate * tRel;
    }
    if (!(ratePerMs > 0)) return exposureMs;
    return clamp(round1((LIVE_LIMITS.targetPeak * 0.8) / ratePerMs), LIVE_LIMITS.minExposureMs, LIVE_LIMITS.maxExposureMs);
  };

  log(`Session start · target ${target.name} · display ${input.display.name} (${input.display.width}×${input.display.height})`);
  progress({ phase: 'prepare', index: 0, total, patch: pattern[0], message: 'Session start' });

  try {
    for (let i = 0; i < total; i++) {
      checkAbort();
      const patch = pattern[i];
      if (whitePeakRate > 0) exposureMs = predictExposure(patch);
      await input.showPatch([patch.r, patch.g, patch.b], patch.label);
      if (settleMs > 0) await sleep(settleMs);
      checkAbort();

      let attempt = 0;
      let accepted: LiveReading | null = null;
      let note = 'Measuring';
      const tooMany = (what: string): Error =>
        new Error(`The phone ${what} for patch ${patch.id} (${patch.label}) after ${attempt} attempts. No report was saved.`);
      for (;;) {
        checkAbort();
        progress({ phase: 'measure', index: i, total, patch, exposureMs: round1(exposureMs), message: note });
        // Every attempt gets its own ID. A late reply from the previous attempt
        // carries the old ID and cannot be taken as the answer to this one.
        const requestId = `${patch.id}:${attempt}:${++requestSeq}`;
        const reply = await input.transport.request({
          type: 'measure',
          patchId: patch.id,
          requestId,
          label: patch.label,
          signal: [patch.r, patch.g, patch.b],
          exposureMs: round1(exposureMs),
          frames: LIVE_LIMITS.framesPerPatch,
          index: i + 1,
          total,
        });
        checkAbort();

        if (!reply || typeof reply !== 'object') {
          rejected++;
          attempt++;
          log(`Discarded an empty reply for patch ${patch.id} (${requestId}).`);
          if (attempt > LIVE_LIMITS.maxRetries) throw tooMany('sent unusable replies');
          continue;
        }

        // The reply must answer THIS attempt. A missing requestId is not
        // accepted: without it a late reading could be mistaken for this one.
        if (reply.requestId !== requestId) {
          rejected++;
          attempt++;
          log(
            `Discarded a late reply or a reply without the current request ID (${String(reply.requestId ?? 'none')} arrived while ${requestId} was active).`,
          );
          if (attempt > LIVE_LIMITS.maxRetries) throw tooMany('kept sending replies that do not answer the current request');
          continue;
        }

        if (reply.type === 'error') {
          const code = typeof reply.code === 'string' && reply.code ? reply.code : 'BAD_REPLY';
          const message = typeof reply.message === 'string' && reply.message ? reply.message : 'The phone did not describe the error.';
          if (reply.patchId !== patch.id) {
            rejected++;
            log(`Discarded a response for patch ${String(reply.patchId)} while patch ${patch.id} was active.`);
            attempt++;
            if (attempt > LIVE_LIMITS.maxRetries) throw tooMany('kept answering for another patch');
            continue;
          }
          const retryable =
            code === 'TIMEOUT' ||
            code === 'DISCONNECTED' ||
            code === 'NOT_OPEN' ||
            code === 'FRAME_FAILED' ||
            code === 'REQUEST_FAILED' ||
            code === 'BUSY';
          if (retryable && attempt < LIVE_LIMITS.maxRetries) {
            attempt++;
            note = `Retry after ${code}`;
            log(`Patch ${patch.id} attempt ${attempt}: ${message} (${code}). Retrying.`);
            await sleep(code === 'BUSY' ? 500 : 200);
            continue;
          }
          throw new Error(`Phone camera error: ${message} (${code})`);
        }

        if (reply.type !== 'reading') {
          rejected++;
          attempt++;
          log(`Discarded a reply of unknown type ${JSON.stringify((reply as { type?: unknown }).type)} for patch ${patch.id}.`);
          if (attempt > LIVE_LIMITS.maxRetries) throw tooMany('sent replies of an unknown type');
          continue;
        }

        const problem = readingProblem(reply);
        if (problem) {
          rejected++;
          attempt++;
          log(`Discarded an invalid reading for patch ${patch.id}: ${problem}.`);
          if (attempt > LIVE_LIMITS.maxRetries) throw tooMany(`sent invalid readings (${problem})`);
          continue;
        }

        if (reply.patchId !== patch.id) {
          rejected++;
          log(`Wrong patch ID: ${reply.patchId} arrived for patch ${patch.id}. The reading was discarded.`);
          attempt++;
          if (attempt > LIVE_LIMITS.maxRetries) throw tooMany('kept sending the wrong patch ID');
          continue;
        }

        const peak = Math.max(reply.mean[0], reply.mean[1], reply.mean[2]);
        const clipped = reply.flags.includes('clipped') || reply.whiteClipPct > 0.05 || peak > 0.9;
        const dark = reply.flags.includes('near-floor') || peak < 0.012;

        if (clipped) {
          // A clipped reading is never accepted. If the camera is already at
          // the shortest exposure this phone / PC allows, stop honestly.
          if (exposureMs <= LIVE_LIMITS.minExposureMs + 1e-9 || attempt >= LIVE_LIMITS.maxRetries) {
            throw new Error(
              `Patch ${patch.id} (${patch.label}) is clipped even at ${round1(exposureMs)} ms, the shortest exposure available. Lower the display brightness (or pick a darker picture mode / add an ND filter) so white is not overexposed, then run the session again. No report was saved.`,
            );
          }
          const next = Math.max(
            LIVE_LIMITS.minExposureMs,
            Math.min(exposureMs * 0.6, (exposureMs * LIVE_LIMITS.targetPeak * 0.8) / Math.max(peak, 0.5)),
          );
          log(`Patch ${patch.id} (${patch.label}) clipped at ${round1(exposureMs)} ms (peak ${peak.toFixed(3)}). Retry at ${round1(next)} ms.`);
          exposureMs = next;
          attempt++;
          note = 'Lower exposure';
          continue;
        }
        if (dark && exposureMs < LIVE_LIMITS.maxExposureMs && attempt < LIVE_LIMITS.maxRetries) {
          const next = Math.min(LIVE_LIMITS.maxExposureMs, exposureMs * ((LIVE_LIMITS.targetPeak * 0.7) / Math.max(peak, 0.02)));
          if (next > exposureMs * 1.001) {
            log(`Patch ${patch.id} (${patch.label}) near the floor at ${round1(exposureMs)} ms (peak ${peak.toFixed(3)}). Retry at ${round1(next)} ms.`);
            exposureMs = next;
            attempt++;
            note = 'Higher exposure';
            continue;
          }
        }

        accepted = reply;
        break;
      }

      readings.set(patch.id, accepted);
      proofReadings.push({
        patchId: patch.id,
        label: patch.label,
        signal: [patch.r, patch.g, patch.b],
        exposureMs: accepted.exposureMs,
        frames: accepted.frames,
        mean: accepted.mean,
        stdErrorPct: accepted.stdErrorPct,
        noisePct: accepted.noisePct,
        whiteClipPct: accepted.whiteClipPct,
        flags: accepted.flags,
      });
      log(
        `Patch ${patch.id} ${patch.label}: ${round1(accepted.exposureMs)} ms, ${accepted.frames} frames, mean ${accepted.mean
          .map((v) => v.toFixed(4))
          .join('/')}, σ ${accepted.stdErrorPct.toFixed(2)}%`,
      );
      const peak = Math.max(accepted.mean[0], accepted.mean[1], accepted.mean[2]);
      if (patch.id === 0) {
        const rate = peak / accepted.exposureMs;
        if (Number.isFinite(rate) && rate > 0) whitePeakRate = rate;
      } else if (patch.group === 'channel') {
        const ch = patch.r > 0 ? 0 : patch.g > 0 ? 1 : 2;
        const tRel = targetRel(target, Math.max(patch.r, patch.g, patch.b));
        if (tRel > 0) channelPeakRate[ch] = peak / accepted.exposureMs / tRel;
      }
      if (peak > 0.05) {
        exposureMs = clamp(exposureMs * (LIVE_LIMITS.targetPeak / peak), LIVE_LIMITS.minExposureMs, LIVE_LIMITS.maxExposureMs);
      }
      progress({ phase: 'measure', index: i + 1, total, patch, exposureMs: round1(exposureMs), reading: accepted, message: 'Measured' });
    }
  } finally {
    try {
      await input.transport.end();
    } catch {
      // The link may already be closed. The session error above is the one that matters.
    }
  }

  checkAbort();

  // Honesty gates on the white patch: a clipped white or a white at the camera
  // floor cannot anchor a tone curve. Refuse to build a diagnostic from it
  // instead of reporting meaningless numbers.
  const whiteCheck = readings.get(0)!;
  const whiteCheckPeak = Math.max(...whiteCheck.mean);
  if (whiteCheck.flags.includes('clipped') || whiteCheck.whiteClipPct > 0.05 || whiteCheckPeak > 0.9) {
    throw new Error(
      'The white patch was clipped by the camera even at the shortest exposure. Lower the display brightness (or pick a darker picture mode / add an ND filter), then run the session again. No report was saved.',
    );
  }
  if (whiteCheck.flags.includes('near-floor') || whiteCheckPeak < 0.004) {
    throw new Error(
      'The phone camera saw almost no light on the white patch. Point the phone camera at the display, keep other light sources away, and run the session again. No report was saved.',
    );
  }

  progress({ phase: 'solve', index: total, total, patch: pattern[total - 1], message: 'Computing diagnostic' });

  const white = readings.get(0)!;
  const driftWhite = readings.get(driftPatchId)!;
  const black = readings.get(pattern.find((p) => p.group === 'gray' && p.r === 0 && p.g === 0 && p.b === 0)!.id)!;
  const fifty = (ch: ChannelKey) => readings.get(pattern.find((p) => p.group === 'channel' && p[ch] === 0.5)!.id)!;
  const channelTone = measureChannelTone(pattern, readings, black, target);

  // Gray tone with black subtracted: the camera sees a display black floor and
  // its own offset, and without removing it the low end of the curve is lifted
  // and a power-law fit is pulled away from the real gamma. Every patch can use
  // a different exposure, so rates (signal / exposure) are compared.
  const whiteRate = Math.max(lumRate(white), 1e-12);
  const blackRate = Math.max(0, Math.min(lumRate(black), 0.5 * whiteRate));
  const whiteSpan = Math.max(whiteRate - blackRate, 1e-12);
  const points: DiagnosticResult['points'] = [];
  let num = 0;
  let den = 0;
  for (const patch of pattern) {
    if (patch.group !== 'gray' || patch.id === driftPatchId) continue;
    const r = readings.get(patch.id)!;
    // A non-black gray patch at the camera floor is noise, not a tone point.
    if (patch.r > 0 && r.flags.includes('near-floor')) {
      log(`Gray ${Math.round(patch.r * 100)}% stayed at the camera floor at ${round1(r.exposureMs)} ms and was left out of the tone curve.`);
      continue;
    }
    const rel = clamp((lumRate(r) - blackRate) / whiteSpan, 0, 1.25);
    const tRel = targetRel(target, patch.r);
    points.push({ signal: patch.r, rel, targetRel: tRel, devPct: (rel - tRel) * 100 });
    if (patch.r >= 0.1 && patch.r < 1 && rel > 1e-6) {
      const lv = Math.log(patch.r);
      num += lv * Math.log(rel);
      den += lv * lv;
    }
  }
  points.sort((a, b) => a.signal - b.signal);
  const measuredGamma = den > 0 ? num / den : 0;

  // Channel balance at 50 % drive relative to each channel's own full drive.
  // The camera channel sees the same leakage of the other primaries at 50 % and
  // at 100 %, so the leak factor cancels (normalising by white does not cancel
  // it: white carries leakage in all three camera channels).
  const camFor = (ch: ChannelKey): number => {
    const t = channelTone.find((x) => x.channel === ch);
    return t && t.cameraChannel >= 0 ? t.cameraChannel : { r: 0, g: 1, b: 2 }[ch];
  };
  const halfRatio = (ch: ChannelKey): number => {
    const cam = camFor(ch);
    const f = readings.get(pattern.find((p) => p.group === 'channel' && p[ch] === 1)!.id)!;
    const half = fifty(ch);
    const b = clamp(rate(black, cam), 0, 0.5 * Math.max(rate(f, cam), 1e-12));
    return (rate(half, cam) - b) / Math.max(rate(f, cam) - b, 1e-12);
  };
  const channelBalance = {
    rg: halfRatio('r') / Math.max(halfRatio('g'), 1e-12),
    bg: halfRatio('b') / Math.max(halfRatio('g'), 1e-12),
  };

  // Full-drive additivity check. If the display channels add, full white is the
  // sum of full red, green and blue: a = M^-1 x(white) must be [1, 1, 1], with
  // M = [x(R 100 %) x(G 100 %) x(B 100 %)] (primaries as columns, camera
  // channels as rows). Rates are used because every patch has its own exposure;
  // black is subtracted from every reading. White rebuilt from a must give back
  // the measured white, otherwise no result is used.
  const additivity = (() => {
    const blackRate = [0, 1, 2].map((c) => Math.max(0, Math.min(rate(black, c), 0.5 * Math.max(rate(white, c), 1e-12))));
    const full = (ch: ChannelKey): [number, number, number] => {
      const f = readings.get(pattern.find((p) => p.group === 'channel' && p[ch] === 1)!.id)!;
      return [0, 1, 2].map((c) => Math.max(rate(f, c) - blackRate[c], 0)) as [number, number, number];
    };
    const Rv = full('r');
    const Gv = full('g');
    const Bv = full('b');
    const Wv = [0, 1, 2].map((c) => Math.max(rate(white, c) - blackRate[c], 0)) as [number, number, number];
    return additivityFromFullDrives(Rv, Gv, Bv, Wv);
  })();
  if (additivity) {
    log(
      `Additivity check: a(white) = ${additivity.a.map((v) => v.toFixed(4)).join('/')} · largest error ${additivity.devPct.toFixed(2)}% (limit ${LIVE_LIMITS.additivityLimitPct}%)`,
    );
  } else {
    log('Additivity check: not available (primaries are too close to dependence or the rebuild check failed).');
  }
  const additivityResult: DiagnosticResult['additivity'] = additivity
    ? {
        a: additivity.a as [number, number, number],
        devPct: additivity.devPct,
        limitPct: LIVE_LIMITS.additivityLimitPct,
        passed: additivity.devPct <= LIVE_LIMITS.additivityLimitPct,
      }
    : null;
  // Drift compares the two whites on the black-subtracted span, so a camera
  // offset does not shrink or inflate the percentage.
  const driftPct = (Math.abs(lumRate(driftWhite) - whiteRate) / whiteSpan) * 100;
  const maxDevPct = Math.max(0, ...points.filter((p) => p.signal >= 0.05).map((p) => Math.abs(p.devPct)));

  const noises = proofReadings.map((r) => r.stdErrorPct);
  const meanNoisePct = noises.reduce((a, b) => a + b, 0) / Math.max(noises.length, 1);
  const maxNoisePct = noises.length ? Math.max(...noises) : 0;
  const durationMs = Date.now() - started;

  const warnings: string[] = [
    'Level C is a diagnostic mode. It measures the black-subtracted gray tone curve relative to the display native white, and the tone response of the red, green and blue channels from their own ramps. Per-channel curves are used for a profile only when full-drive additivity passes; otherwise all channels use the gray curve. It makes no ΔE, cd/m², white point or gamut claims.',
    'Readings come from the live phone camera over the Wi-Fi or hotspot link, with RAW frames and locked manual settings. A phone camera is not a calibrated colorimeter: the phone has no colour calibration.',
  ];
  const weakChannels = channelTone.filter((t) => !t.reliable).map((t) => ({ r: 'red', g: 'green', b: 'blue' })[t.channel]);
  if (weakChannels.length > 0) {
    warnings.push(
      `The ${weakChannels.join(', ')} channel did not give a strong enough response to measure its tone curve. Those channels are not corrected by a channel-specific curve. Point the phone camera at the centre of the display, darken the room and run again.`,
    );
  }
  if (additivity && additivity.devPct > LIVE_LIMITS.additivityLimitPct) {
    warnings.push(
      `Additivity check failed: full white gives ${additivity.a
        .map((v) => `${(v * 100).toFixed(1)}%`)
        .join(' / ')} of the full red + green + blue sum (largest error ${additivity.devPct.toFixed(1)}%). The display channels do not add at full drive, so the per-channel ramps are not decomposed into channel gain and balance. Per-channel curves are not used: the profile corrects all three channels with the gray curve. Let the display warm up and run again; treat the curve shapes as provisional.`,
    );
  } else if (!additivity) {
    warnings.push(
      'Additivity of the full red, green and blue drives could not be checked (the primary responses were too close to dependence or the rebuild check failed). Per-channel curves are not used: the profile corrects all three channels with the gray curve.',
    );
  }
  if (driftPct > LIVE_LIMITS.maxDriftPct) {
    warnings.push(
      `White drifted ${driftPct.toFixed(1)}% during the session (first white against the last white). Let the display warm up longer and run again.`,
    );
  }
  if (maxNoisePct > LIVE_LIMITS.maxNoisePct) {
    warnings.push(`Reading noise reached ${maxNoisePct.toFixed(2)}% on the noisiest patch. Darken the room, steady the phone and run again.`);
  }
  if (rejected > 0) {
    warnings.push(
      `${rejected} response${rejected === 1 ? ' was' : 's were'} discarded because the patch ID or request ID did not match, or the reading was malformed.`,
    );
  }

  const result: SessionResult = {
    id: `vd-live-${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    software: SOFTWARE,
    simulated: false,
    level: 'C',
    levelName: TRUST_NAMES.C,
    display: {
      id: String(input.display.id),
      name: input.display.name,
      size: `${input.display.width} × ${input.display.height}`,
      technology: 'Live display',
      connection: `Full-screen patch window · ${input.display.refreshRate ? `${input.display.refreshRate} Hz · ` : ''}${
        input.display.colorDepth ? `${input.display.colorDepth}-bit` : 'SDR'
      }`,
      refreshHz: input.display.refreshRate,
      bitDepth: input.display.colorDepth,
      hdr: false,
      edid: '—',
    },
    phone: {
      id: 'live-phone',
      name: device,
      lens: caps.lens ?? '—',
      sensor: `RAW_SENSOR · ${caps.cfa ?? 'RGGB'}`,
      osBuild: caps.osBuild ?? '',
      cameraId: caps.cameraId ?? '—',
    },
    anchor: null,
    target: {
      id: target.id,
      name: target.name,
      whiteName: target.whiteName,
      curve: target.curve,
      gamma: target.gamma,
      luminanceRequested: 0,
      luminanceReached: null,
    },
    warmup: { repeatabilityDE: 0, driftDE: 0 },
    preflight: null,
    native: { whiteXy: { x: 0, y: 0 }, whiteNits: 0, blackNits: null, primaries: null, peakNits: null },
    coverage: null,
    coverageLabel: 'Not measured at Level C',
    before: null,
    after: null,
    tone: null,
    correction: null,
    gains: null,
    model: null,
    luminanceLimited: false,
    whiteOutOfGamut: false,
    verify: null,
    gates: [
      {
        id: 'level-c',
        label: 'Anchored accuracy claims',
        limit: 'Needs Level A or B',
        value: 'Not evaluated',
        passed: null,
        detail: 'Level C is diagnostic. No ΔE, no cd/m², no white point, no gamut claims.',
      },
    ],
    diagnostic: {
      points,
      measuredGamma,
      gammaTarget: gammaTargetLabel(target),
      maxDevPct,
      whiteRel: 1,
      channelBalance,
      channelTone,
      additivity: additivityResult,
      note: 'Black-subtracted gray tone curve relative to the display native white. Per-channel tone comes from the red, green and blue ramps (0% to 100% drive) and is used for a profile only when full-drive additivity passes; otherwise every channel uses the gray curve. Channel ratios at 50% compare each channel with its own full drive, so linear camera crosstalk cancels. Channel tone still includes the camera spectral response: the phone has no colour calibration. White point, primaries and absolute colour are not measured.',
    },
    warnings,
    rejectedReadings: rejected,
    verdict: 'diagnostic',
    live: {
      transport: 'wifi-lan',
      bridgeVersion: hello.bridgeVersion ?? '',
      device,
      sdk: hello.sdk ?? 0,
      cameraId: caps.cameraId ?? '',
      hardwareLevel: caps.hardwareLevel ?? '',
      rawFormat: `RAW_SENSOR ${caps.cfa ?? 'RGGB'}`,
      exposureRangeMs: [caps.exposureRangeMs?.[0] ?? 0, caps.exposureRangeMs?.[1] ?? 0],
      isoRange: [caps.isoRange?.[0] ?? 0, caps.isoRange?.[1] ?? 0],
      lens: caps.lens ?? '',
      readings: proofReadings,
      meanNoisePct,
      maxNoisePct,
      driftPct,
      rejected,
      durationMs,
      log: logLines,
    },
  };

  progress({ phase: 'done', index: total, total, patch: pattern[total - 1], message: 'Done' });
  return result;
}
