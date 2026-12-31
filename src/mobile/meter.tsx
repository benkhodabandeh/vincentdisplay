import { useEffect, useState } from 'react';
import {
  CAPTURE_VERSION,
  CONDITION_INFO,
  MOBILE_TEST_PATTERN,
  ReadingCollector,
  cameraFor,
  toReadingMessage,
  type ConditionKey,
  type PatchReading,
  type PatternPatch,
  type PreflightReport,
  type SessionLogEntry,
  type SimConditions,
} from '../core/capture';
import type { PhonePreset } from '../core/simulator';
import { Icon } from '../ui/icons';
import { cssRgb, downloadText, sleep } from '../ui/util';
import { LensGlyph, Note, Pill, Ring, Spinner } from './ui';

const PATCH_MS = 200;
const RETAKE_MS = 460;
const CHANNEL_COLORS = ['#ff7062', '#6fd6a4', '#7aa7f5'];

interface SessionSummary {
  total: number;
  accepted: number;
  discarded: number;
  meanNoisePct: number;
  maxNoisePct: number;
  peakTempC: number;
  durationMs: number;
  readings: PatchReading[];
  log: SessionLogEntry[];
}

type SessionState =
  | { phase: 'running'; index: number; current: PatternPatch; reading: PatchReading | null; discard: string | null; doneCount: number }
  | { phase: 'done'; summary: SessionSummary };

export function MeterView({
  phone,
  conditions,
  active,
  report,
  captureToken,
  onRunPreflight,
  onGoChecks,
  onGoDevice,
  onStartCapture,
  notify,
}: {
  phone: PhonePreset;
  conditions: SimConditions;
  active: ConditionKey[];
  report: PreflightReport | null;
  captureToken: number;
  onRunPreflight: () => void;
  onGoChecks: () => void;
  onGoDevice: () => void;
  onStartCapture: () => void;
  notify: (msg: string, tone?: 'ok' | 'bad') => void;
}) {
  const [session, setSession] = useState<SessionState | null>(null);

  // A capture opens on its own screen: start it at the top.
  const phase = session?.phase ?? 'idle';
  useEffect(() => {
    document.querySelector('.m-content')?.scrollTo({ top: 0 });
  }, [phase]);

  useEffect(() => {
    if (captureToken === 0) return;
    let cancel = false;

    const run = async () => {
      const cam = cameraFor(phone.id, conditions);
      const collector = new ReadingCollector();
      collector.start(Date.now());
      const startedAt = performance.now();
      const accepted: PatchReading[] = [];
      const total = MOBILE_TEST_PATTERN.length;
      let discard: string | null = null;

      for (let i = 0; i < total; i++) {
        const patch = MOBILE_TEST_PATTERN[i];
        collector.expect(patch.id);
        // The PC has drawn the patch. Give the display time to settle, then read it.
        await sleep(PATCH_MS);
        if (cancel) return;

        let reading = cam.capturePatch(patch);
        if (conditions.staleId && patch.id === 5) {
          // The response arrives late with the previous patch ID. The PC must discard it.
          discard = collector.submit({ ...toReadingMessage(reading), patchId: patch.id - 1 }).reason ?? null;
          setSession({ phase: 'running', index: i, current: patch, reading, discard, doneCount: i });
          await sleep(RETAKE_MS);
          if (cancel) return;
          reading = cam.capturePatch(patch);
        }
        const result = collector.submit(toReadingMessage(reading));
        discard = null;
        if (result.accepted) accepted.push(reading);

        setSession({ phase: 'running', index: i, current: patch, reading, discard, doneCount: i + 1 });
        await sleep(90);
        if (cancel) return;
      }

      const noises = accepted.map((r) => r.stdErrorPct);
      const summary: SessionSummary = {
        total,
        accepted: collector.readings.size,
        discarded: collector.log.filter((l) => l.kind !== 'accepted').length,
        meanNoisePct: noises.reduce((a, b) => a + b, 0) / Math.max(1, noises.length),
        maxNoisePct: noises.length > 0 ? Math.max(...noises) : 0,
        peakTempC: accepted.length > 0 ? Math.max(...accepted.map((r) => r.temperatureC)) : cam.temperatureC,
        durationMs: Math.round(performance.now() - startedAt),
        readings: accepted,
        log: [...collector.log],
      };
      setSession({ phase: 'done', summary });
    };

    void run();
    return () => {
      cancel = true;
    };
  }, [captureToken, phone.id, conditions]);

  /* ------------------------------------------------------------ */
  /* Capture in progress                                           */
  /* ------------------------------------------------------------ */
  if (session?.phase === 'running') {
    const { index, current, reading, discard, doneCount } = session;
    const total = MOBILE_TEST_PATTERN.length;
    const fraction = Math.min(1, (doneCount + (discard ? 0 : 0.5)) / total);
    const bg = cssRgb(current.r, current.g, current.b);
    const glow = cssRgb(current.r * 0.85, current.g * 0.85, current.b * 0.85);
    const signal = reading ? reading.mean : [0, 0, 0];
    const belowFloor = reading?.flags.includes('near-floor') ?? false;

    return (
      <div className="m-cap m-anim">
        <div className="m-cap-head">
          <div>
            <div className="m-eyebrow">Simulated PC session</div>
            <h1 className="m-h1">
              Reading <em>quietly.</em>
            </h1>
          </div>
          <div className="m-cap-count">
            <b>{String(index + 1).padStart(2, '0')}</b> / {total}
          </div>
        </div>

        <div className="m-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={doneCount}>
          <i style={{ width: `${fraction * 100}%` }} />
        </div>

        <div className="m-patch">
          <div className="m-swatch" style={{ background: bg, boxShadow: `0 30px 60px -32px ${glow}, inset 0 1px 0 rgba(255,255,255,0.18)` }}>
            <span className="patch-tag">PATCH {String(current.id + 1).padStart(2, '0')}</span>
            {reading && <span className="patch-temp">exposure {reading.exposureMs} ms</span>}
          </div>
          <div className="m-patch-row">
            <b>{current.label}</b>
            <span className="mono">
              R {current.r.toFixed(2)} · G {current.g.toFixed(2)} · B {current.b.toFixed(2)}
            </span>
          </div>
        </div>

        <div className="m-card">
          <div className="m-k">RAW signal · black level removed</div>
          <div className="m-bars">
            {(['R', 'G', 'B'] as const).map((ch, i) => (
              <div key={ch} className="m-bar-row">
                <b style={{ color: CHANNEL_COLORS[i] }}>{ch}</b>
                <i>
                  <em style={{ width: `${Math.min(100, signal[i] * 100)}%`, background: CHANNEL_COLORS[i], boxShadow: `0 0 12px ${CHANNEL_COLORS[i]}66` }} />
                </i>
                <span>{signal[i].toFixed(4)}</span>
              </div>
            ))}
          </div>
          <div className="m-raw-foot">
            <span>
              <i>frames</i>
              {reading?.frames ?? '—'}
            </span>
            <span>
              <i>σ</i>
              {reading ? `${reading.stdErrorPct}%` : '—'}
            </span>
            <span>
              <i>exp</i>
              {reading ? `${reading.exposureMs} ms` : '—'}
            </span>
            <span>
              <i>temp</i>
              {reading ? `${reading.temperatureC.toFixed(1)} °C` : '—'}
            </span>
          </div>
          {belowFloor && <div className="m-flag">Below the instrument floor for this patch. The PC lists it separately with its uncertainty.</div>}
        </div>

        {discard && (
          <div className="m-discard m-fade" role="status">
            <Icon name="alert" />
            <span>
              <b>Discarded.</b> {discard} The PC asks for the patch again.
            </span>
          </div>
        )}

        <div className="m-cap-actions">
          <div className="m-idle" style={{ marginBottom: 0 }}>
            <Spinner size={13} /> 8 RAW frames per patch · exposure chosen per patch
          </div>
        </div>
      </div>
    );
  }

  /* ------------------------------------------------------------ */
  /* Session summary                                               */
  /* ------------------------------------------------------------ */
  if (session?.phase === 'done') {
    const s = session.summary;
    const discardedEntries = s.log.filter((l) => l.kind !== 'accepted');
    const exportJson = () => {
      const payload = {
        app: 'Vincent Display for Android',
        version: CAPTURE_VERSION,
        simulated: true,
        exportedAt: new Date().toISOString(),
        phone: { id: phone.id, name: phone.name, osBuild: phone.osBuild },
        conditions,
        preflight: report ? { at: report.at, ok: report.ok, checks: report.checks.map((c) => ({ id: c.id, status: c.status, summary: c.summary })) } : null,
        pattern: MOBILE_TEST_PATTERN,
        readings: s.readings,
        log: s.log,
        durationMs: s.durationMs,
      };
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      downloadText(`vincent-android-session-${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json');
      notify('Session JSON saved to downloads.');
    };

    return (
      <div className="m-done m-anim">
        <div className="m-done-mark">
          <Icon name="check" strokeWidth={2.2} />
        </div>
        <div className="m-eyebrow">Session complete</div>
        <h1 className="m-h1">
          Sent to the <em>PC.</em>
        </h1>
        <p className="m-lede">
          {s.accepted} reading{s.accepted === 1 ? '' : 's'} for {s.total} patches. Each one carries its patch ID and RAW statistics. The PC solves the
          correction; the phone never estimates color.
        </p>

        <div className="m-stat-grid">
          <div className="m-stat">
            <div className="m-k">Readings accepted</div>
            <div className="v">
              {s.accepted}
              <small>/{s.total}</small>
            </div>
            <div className="s">Each with its patch ID</div>
          </div>
          <div className="m-stat">
            <div className="m-k">Discarded</div>
            <div className="v" style={{ color: s.discarded > 0 ? 'var(--warn)' : undefined }}>
              {s.discarded}
            </div>
            <div className="s">{s.discarded > 0 ? 'Re-measured and accepted' : 'Every ID matched'}</div>
          </div>
          <div className="m-stat">
            <div className="m-k">Mean noise</div>
            <div className="v">
              {s.meanNoisePct.toFixed(2)}
              <small>%</small>
            </div>
            <div className="s">Frame standard error</div>
          </div>
          <div className="m-stat">
            <div className="m-k">Peak sensor</div>
            <div className="v">
              {s.peakTempC.toFixed(1)}
              <small>°C</small>
            </div>
            <div className="s">{s.peakTempC < 38 ? 'No cool-down pause needed' : 'Cool-down pause advised'}</div>
          </div>
        </div>

        {discardedEntries.length > 0 && (
          <Note tone="warn" icon="alert">
            {discardedEntries.length} reading{discardedEntries.length === 1 ? ' was' : 's were'} discarded and not averaged in:{' '}
            {discardedEntries.map((l) => l.text).join(' ')}
          </Note>
        )}

        <div className="m-card" style={{ marginTop: 12 }}>
          <div className="m-k">Session log · {(s.durationMs / 1000).toFixed(1)} s</div>
          <ul className="m-log">
            {s.log.map((l, i) => (
              <li key={`${l.atMs}-${i}`} className={l.kind}>
                <b>{String(l.atMs / 1000).padStart(5, '0')}s</b>
                <span>{l.text}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="m-cap-actions">
          <button className="m-btn ghost small" onClick={exportJson}>
            <Icon name="download" /> Export session JSON
          </button>
          <button className="m-btn primary" onClick={() => setSession(null)}>
            <Icon name="check" /> Done
          </button>
        </div>
      </div>
    );
  }

  /* ------------------------------------------------------------ */
  /* Meter home                                                    */
  /* ------------------------------------------------------------ */
  const passed = report ? report.checks.filter((c) => c.status === 'pass').length : 0;
  const failed = report ? report.checks.filter((c) => c.status === 'fail') : [];

  return (
    <div className="m-page m-anim">
      <div className="m-eyebrow">Phone-based display calibration</div>
      <h1 className="m-h1">
        Your phone, a <em>careful</em> meter.
      </h1>
      <p className="m-lede">Vincent Display reads RAW camera signal from your monitor patches. The phone measures. The PC decides what the numbers may claim.</p>

      <button className="m-cam" onClick={onGoDevice} aria-label="Change camera">
        <LensGlyph />
        <span className="m-cam-text">
          <b>{phone.name}</b>
          <small>Virtual RAW camera · {phone.aperture}</small>
        </span>
        <Icon name="chevronRight" />
      </button>

      {active.length > 0 && (
        <div className="m-faultline" style={{ marginTop: 12, marginBottom: 0 }}>
          <Pill tone="warn" pulse>
            Test conditions
          </Pill>
          {active.map((k) => (
            <Pill key={k} tone="warn">
              {CONDITION_INFO.find((c) => c.key === k)?.label ?? k}
            </Pill>
          ))}
        </div>
      )}

      <div className="m-sec">
        <h2>Session</h2>
        <span>{report?.ok ? 'Step 2 of 2' : 'Step 1 of 2'} · Simulated link</span>
      </div>

      <div className="m-flow">
        <div className="m-card">
          <div className="m-flow-head">
            <div>
              <div className="m-k">Preflight</div>
              <div className="m-flow-title">{report ? (report.ok ? 'Meter ready.' : 'Needs attention.') : 'Check the meter.'}</div>
            </div>
            <Ring value={passed} total={6} tone={report ? (report.ok ? 'ok' : 'bad') : 'gold'} />
          </div>

          {!report && (
            <>
              <p className="m-flow-text">Six checks run on the camera first: capability, read-back, dark frames, flicker, linearity, placement.</p>
              <button className="m-btn primary" onClick={onRunPreflight}>
                <Icon name="shield" /> Run preflight
              </button>
            </>
          )}

          {report && report.ok && (
            <div className="m-okline">
              <Icon name="check" />
              <span style={{ flex: 1 }}>All 6 checks passed. A reading counts only after every check passes.</span>
              <button className="m-link" onClick={onGoChecks}>
                Details <Icon name="chevronRight" />
              </button>
            </div>
          )}

          {report && !report.ok && (
            <>
              <div className="m-fails">
                {failed.map((f) => (
                  <div key={f.id} className="m-fail-row">
                    <Icon name="x" strokeWidth={2.4} />
                    <span>
                      <b>{f.title}.</b> {f.summary}
                    </span>
                  </div>
                ))}
              </div>
              <button className="m-btn ghost small" onClick={onGoChecks}>
                Review checks <Icon name="chevronRight" />
              </button>
            </>
          )}
        </div>

        {report?.ok && (
          <div className="m-card">
            <div className="m-flow-head">
              <div>
                <div className="m-k">Step 2 · Capture</div>
                <div className="m-flow-title">Measure the patches.</div>
              </div>
            </div>
            <p className="m-flow-text">A simulated PC sends 31 patches: 11 grays, 12 ramps and 8 colors. The phone answers each one with 8 RAW frames.</p>
            <button className="m-btn primary" onClick={onStartCapture}>
              <Icon name="play" /> Start capture session
            </button>
          </div>
        )}
      </div>

      <Note icon="info">
        <b>Simulated link and camera.</b> No PC is connected in this build. The phone plays the PC session itself, and every reading comes from a virtual
        RAW sensor. Nothing here is a measurement of real hardware.
      </Note>
    </div>
  );
}
