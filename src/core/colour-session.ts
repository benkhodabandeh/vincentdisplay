/**
 * Live colour-measurement session (Level B estimate).
 *
 * Drives a small set of full-screen colour patches on the display, measures
 * each with the phone over the same Wi-Fi / hotspot link as the Level C session, and asks
 * `buildColourReport` to fit an anchor-constrained camera→XYZ matrix and
 * validate it on independent patches.
 *
 * The session deliberately reuses the Level C transport and read-back contract
 * (exact requestId, finite means, clipping/floor retries) but has its own
 * exposure hints because saturated primaries need different exposure than
 * gray ramps.
 */
import {
  buildColourReport,
  parseCameraColourMatrices,
  type ColourReport,
  type ColourRole,
  type ColourSample,
} from './camera-colour';
import type { DisplayAnchor } from './display-anchor';
import type { LiveReply, LiveTransport } from './live';

export interface ColourPatchDef {
  id: number;
  label: string;
  role: ColourRole;
  signal: [number, number, number];
  /** Starting exposure for this patch on the reference Pixel setup. */
  expHintMs: number;
}

/**
 * Ten patches: the four anchor colours, the three additive secondaries and
 * three neutrals. Neutrals and secondaries are the held-out validation set.
 */
export const COLOUR_PATCHES: ColourPatchDef[] = [
  { id: 101, label: 'White', role: 'white', signal: [1, 1, 1], expHintMs: 15 },
  { id: 102, label: 'Red', role: 'red', signal: [1, 0, 0], expHintMs: 15 },
  { id: 103, label: 'Green', role: 'green', signal: [0, 1, 0], expHintMs: 10 },
  { id: 104, label: 'Blue', role: 'blue', signal: [0, 0, 1], expHintMs: 40 },
  { id: 105, label: 'Yellow', role: 'yellow', signal: [1, 1, 0], expHintMs: 15 },
  { id: 106, label: 'Cyan', role: 'cyan', signal: [0, 1, 1], expHintMs: 15 },
  { id: 107, label: 'Magenta', role: 'magenta', signal: [1, 0, 1], expHintMs: 25 },
  { id: 108, label: 'Gray 75%', role: 'gray', signal: [0.75, 0.75, 0.75], expHintMs: 30 },
  { id: 109, label: 'Gray 50%', role: 'gray', signal: [0.5, 0.5, 0.5], expHintMs: 70 },
  { id: 110, label: 'Gray 25%', role: 'gray', signal: [0.25, 0.25, 0.25], expHintMs: 240 },
];

const LIMITS = {
  minExposureMs: 0.08,
  maxExposureMs: 250,
  maxAttempts: 8,
  frames: 8,
  settleMs: 420,
  targetPeak: 0.7,
  clipPeak: 0.9,
  floorPeak: 0.06,
};

export interface ColourProgress {
  phase: 'prepare' | 'measure' | 'solve' | 'done';
  pass: number;
  passes: number;
  index: number;
  total: number;
  patch: ColourPatchDef;
  exposureMs?: number;
  message?: string;
}

export interface ColourSessionInput {
  transport: LiveTransport;
  anchor: DisplayAnchor;
  showPatch: (signal: [number, number, number], label: string) => Promise<void>;
  onProgress?: (p: ColourProgress) => void;
  log?: (line: string) => void;
  signal?: AbortSignal;
  /** Number of full passes (default 2: the second gives repeatability). */
  passes?: number;
  settleMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function validMean(reply: Extract<LiveReply, { type: 'reading' }>): string | null {
  const m = reply.mean;
  if (!Array.isArray(m) || m.length !== 3) return 'mean is not three values';
  for (const v of m) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 'mean contains a non-finite value';
    if (v < -1 || v > 2) return `mean ${v} is outside the plausible range`;
  }
  if (!(reply.exposureMs > 0) || !Number.isFinite(reply.exposureMs)) return 'bad exposure';
  return null;
}

/**
 * Run the colour session. Throws with a user-readable message when the link or
 * the readings cannot be trusted; never returns a report built from missing
 * or clipped data.
 */
export async function runColourSession(input: ColourSessionInput): Promise<ColourReport> {
  const passes = Math.max(1, Math.min(3, input.passes ?? 2));
  const settleMs = input.settleMs ?? LIMITS.settleMs;
  const log = (line: string) => input.log?.(line);
  const checkAbort = () => {
    if (input.signal?.aborted) throw new Error('Colour session cancelled.');
  };
  const progress = (p: ColourProgress) => input.onProgress?.(p);

  const hello = await input.transport.hello();
  if (!hello?.ok) {
    throw new Error('The phone did not answer. Check that both devices are on the same Wi-Fi network (or the phone hotspot) and keep the phone app open.');
  }
  const major = String(hello.bridgeVersion ?? '').split('.')[0];
  if (!/^\d+$/.test(major) || Number(major) !== 1) {
    throw new Error(`The phone app reports bridge ${hello.bridgeVersion ?? 'unknown'}; this PC app needs bridge 1.x.`);
  }
  const factoryMatrices = parseCameraColourMatrices(hello.capabilities?.colourMatrices ?? null);
  log(`Colour session · anchor: ${input.anchor.sourceLabel} · factory matrices ${factoryMatrices ? 'present (cross-check only)' : 'absent'}`);

  const samples: ColourSample[] = [];
  const total = COLOUR_PATCHES.length * passes;
  let done = 0;
  let requestSeq = 0;

  try {
    for (let pass = 1; pass <= passes; pass++) {
      for (const patch of COLOUR_PATCHES) {
        checkAbort();
        await input.showPatch(patch.signal, patch.label);
        if (settleMs > 0) await sleep(settleMs);
        checkAbort();

        let exposureMs = patch.expHintMs;
        let accepted: ColourSample | null = null;
        let lastProblem = 'no reply';
        let zeroStreak = 0;

        for (let attempt = 0; attempt < LIMITS.maxAttempts; attempt++) {
          checkAbort();
          progress({
            phase: 'measure', pass, passes, index: done, total, patch,
            exposureMs, message: attempt === 0 ? 'Measuring' : `Retrying (${attempt})`,
          });
          const requestId = `colour-${patch.id}-p${pass}-a${attempt}-${++requestSeq}`;
          const reply = await input.transport.request({
            type: 'measure',
            patchId: patch.id,
            requestId,
            label: patch.label,
            signal: patch.signal,
            exposureMs: Math.round(exposureMs * 1000) / 1000,
            frames: LIMITS.frames,
            index: done + 1,
            total,
          });
          checkAbort();

          if (!reply || typeof reply !== 'object') {
            lastProblem = 'empty reply';
            continue;
          }
          if (reply.requestId !== requestId) {
            // A late reply from an earlier attempt: discard and keep waiting.
            lastProblem = 'stale requestId';
            continue;
          }
          if (reply.type === 'error') {
            lastProblem = `${reply.code}: ${reply.message}`;
            // Busy/transient errors are worth a retry; the loop handles them.
            await sleep(250);
            continue;
          }

          const invalid = validMean(reply);
          if (invalid) {
            lastProblem = invalid;
            continue;
          }

          const peak = Math.max(...reply.mean);
          const clipped = reply.flags.includes('clipped') || peak > LIMITS.clipPeak;
          const tooDark = (reply.flags.includes('near-floor') || peak < LIMITS.floorPeak);

          // Two essentially black frames in a row means no light is reaching the
          // camera: display asleep/locked, patch window hidden, or phone not facing
          // it. Fail fast instead of ramping to the ceiling and accepting zeros
          // (which would make the colour matrix singular).
          if (peak < 0.002) {
            zeroStreak++;
            if (zeroStreak >= 2) {
              throw new Error(
                `The phone sees no light for “${patch.label}” (near-zero RAW signal around ${exposureMs.toFixed(0)} ms). ` +
                'Wake the PC display, make sure the full-screen colour window is visible on the display the phone faces, ' +
                'and check the phone is pointed at it. No colour report was saved.',
              );
            }
          } else {
            zeroStreak = 0;
          }

          if (clipped) {
            exposureMs = Math.max(LIMITS.minExposureMs, exposureMs * 0.45);
            lastProblem = `clipped at peak ${peak.toFixed(3)}`;
            continue;
          }
          if (tooDark) {
            if (exposureMs < LIMITS.maxExposureMs - 1e-6) {
              exposureMs = Math.min(LIMITS.maxExposureMs, exposureMs * 2.1);
              lastProblem = `near floor at peak ${peak.toFixed(3)}`;
              continue;
            }
            // At the exposure ceiling and still below the floor: do not accept zeros.
            lastProblem = `near-floor (peak ${peak.toFixed(4)}) at the ${LIMITS.maxExposureMs} ms exposure ceiling`;
            break;
          }

          const exp = Math.max(reply.exposureMs, 1e-6);
          accepted = {
            label: patch.label,
            role: patch.role,
            signal: patch.signal,
            rate: [reply.mean[0] / exp, reply.mean[1] / exp, reply.mean[2] / exp],
            exposureMs: reply.exposureMs,
            stdErrorPct: reply.stdErrorPct,
            flags: reply.flags,
            pass,
          };
          break;
        }

        if (!accepted) {
          throw new Error(
            `The phone could not measure “${patch.label}” cleanly after ${LIMITS.maxAttempts} attempts (${lastProblem}). ` +
            'Lower the display brightness or move the phone closer/centred, then try again. No colour report was saved.',
          );
        }

        samples.push(accepted);
        done++;
        progress({
          phase: 'measure', pass, passes, index: done, total, patch,
          exposureMs: accepted.exposureMs, message: 'Measured',
        });
        log(`p${pass} ${patch.label}: exp ${accepted.exposureMs.toFixed(1)} ms rate [${accepted.rate.map((v) => v.toFixed(4)).join(', ')}]`);
      }
    }

    progress({ phase: 'solve', pass: passes, passes, index: total, total, patch: COLOUR_PATCHES[0], message: 'Fitting the colour model' });
    const first = samples.filter((s) => s.pass === 1);
    const repeat = passes > 1 ? samples.filter((s) => s.pass === 2) : undefined;
    const report = buildColourReport({ anchor: input.anchor, samples: first, repeatSamples: repeat, factoryMatrices });
    progress({ phase: 'done', pass: passes, passes, index: total, total, patch: COLOUR_PATCHES[0], message: 'Done' });
    log(`Colour model: trusted=${report.trusted} median ΔE₀₀ ${report.validation.medianChromaDE.toFixed(2)} max ${report.validation.maxChromaDE.toFixed(2)}`);
    return report;
  } finally {
    try {
      await input.transport.end();
    } catch {
      /* link end is best-effort */
    }
  }
}
