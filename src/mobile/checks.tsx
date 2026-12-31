import { useEffect, useRef, useState } from 'react';
import {
  CAPTURE_LIMITS,
  CONDITION_INFO,
  activeConditions,
  cameraFor,
  runPreflight,
  type FlickerResult,
  type LinearityResult,
  type PlacementResult,
  type PreflightCheck,
  type PreflightId,
  type PreflightReport,
  type SimConditions,
} from '../core/capture';
import { Icon } from '../ui/icons';
import { sleep } from '../ui/util';
import { Kv, Pill, Spinner } from './ui';

const PACE_MS = 330;
const MONO = 'JetBrains Mono Variable, monospace';

const PLACEHOLDERS: Array<{ id: PreflightId; title: string; hint: string }> = [
  { id: 'capability', title: 'Device capability', hint: 'RAW_SENSOR, MANUAL_SENSOR and hardware level' },
  { id: 'readback', title: 'Settings read-back', hint: 'Requested values against the capture result' },
  { id: 'dark', title: 'Dark frames', hint: 'Black level, drift and noise floor' },
  { id: 'flicker', title: 'Flicker analysis', hint: 'PWM depth and exposure averaging' },
  { id: 'linearity', title: 'Linearity sweep', hint: 'Signal per exposure from 8 to 100 ms' },
  { id: 'placement', title: 'Placement and light', hint: 'Framing, tilt and room light' },
];

export function ChecksView({
  phoneId,
  conditions,
  report,
  runToken,
  onReport,
  onRun,
  onGoDevice,
}: {
  phoneId: string;
  conditions: SimConditions;
  report: PreflightReport | null;
  runToken: number;
  onReport: (r: PreflightReport) => void;
  onRun: () => void;
  onGoDevice: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [live, setLive] = useState<PreflightCheck[] | null>(null);
  const [revealed, setRevealed] = useState(0);
  const [open, setOpen] = useState<Set<PreflightId>>(new Set());
  const reportRef = useRef(onReport);
  reportRef.current = onReport;

  useEffect(() => {
    if (runToken === 0) return;
    let cancel = false;
    const next = runPreflight(cameraFor(phoneId, conditions));
    setLive(next.checks);
    setRevealed(0);
    setOpen(new Set());
    setRunning(true);
    (async () => {
      for (let i = 1; i <= next.checks.length; i++) {
        await sleep(PACE_MS);
        if (cancel) return;
        setRevealed(i);
      }
      await sleep(160);
      if (cancel) return;
      setRunning(false);
      const failed = next.checks.filter((c) => c.status === 'fail');
      setOpen(new Set(failed.map((c) => c.id)));
      reportRef.current(next);
    })();
    return () => {
      cancel = true;
    };
    // The run starts only when the token changes; phoneId and conditions are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runToken]);

  const active = activeConditions(conditions);
  const source: PreflightCheck[] = running ? (live ?? []).slice(0, revealed) : (live ?? report?.checks ?? []);
  const idle = !running && !report;
  const nextPlaceholder = running ? PLACEHOLDERS[Math.min(revealed, PLACEHOLDERS.length - 1)] : null;

  const toggle = (id: PreflightId) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const failedCount = report ? report.checks.filter((c) => c.status === 'fail').length : 0;

  return (
    <div className="m-page m-anim">
      <div className="m-eyebrow">Preflight</div>
      <h1 className="m-h1">
        Check the <em>meter.</em>
      </h1>
      <p className="m-lede">Six checks run on the camera before any reading counts. A failed check stops the session and names the next action.</p>

      {active.length > 0 && (
        <div className="m-faultline">
          {active.map((k) => (
            <Pill key={k} tone="warn">
              {CONDITION_INFO.find((c) => c.key === k)?.label ?? k}
            </Pill>
          ))}
        </div>
      )}

      <button className="m-btn primary" onClick={onRun} disabled={running}>
        {running ? (
          <>
            <Spinner /> Running checks…
          </>
        ) : (
          <>
            <Icon name="shield" /> {report ? 'Run checks again' : 'Run preflight'}
          </>
        )}
      </button>

      {report && !running && (
        <div className={`m-note ${report.ok ? '' : 'bad'}`} style={{ marginTop: 12 }}>
          <Icon name={report.ok ? 'check' : 'alert'} />
          <div>
            {report.ok ? (
              'All 6 checks passed. A reading counts only after every check passes.'
            ) : (
              <>
                {failedCount} check{failedCount === 1 ? '' : 's'} failed. Open the red card to read the cause and the next action.{' '}
                <button className="m-link" onClick={onGoDevice}>
                  Change a test condition <Icon name="chevronRight" />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <div className="m-checks">
        {idle &&
          PLACEHOLDERS.map((p) => (
            <div key={p.id} className="m-check">
              <div className="m-check-head">
                <span className="m-state">
                  <span style={{ width: 5, height: 5, borderRadius: '50%', background: 'currentColor' }} />
                </span>
                <span className="m-check-body">
                  <span className="m-check-title">{p.title}</span>
                  <span className="m-check-sum">{p.hint}</span>
                </span>
              </div>
            </div>
          ))}
        {source.map((c) => (
          <CheckCard key={c.id} check={c} open={open.has(c.id)} onToggle={() => toggle(c.id)} />
        ))}
        {nextPlaceholder && (
          <div key={nextPlaceholder.id} className="m-check">
            <div className="m-check-head">
              <span className="m-state">
                <Spinner />
              </span>
              <span className="m-check-body">
                <span className="m-check-title">{nextPlaceholder.title}</span>
                <span className="m-check-sum">Running…</span>
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function CheckCard({ check, open, onToggle }: { check: PreflightCheck; open: boolean; onToggle: () => void }) {
  return (
    <div className={`m-check ${check.status} ${open ? 'open' : ''} m-anim`}>
      <button className="m-check-head" onClick={onToggle} aria-expanded={open}>
        <span className="m-state">
          {check.status === 'pass' ? <Icon name="check" strokeWidth={2.4} /> : <Icon name="x" strokeWidth={2.4} />}
        </span>
        <span className="m-check-body">
          <span className="m-check-title">{check.title}</span>
          <span className="m-check-sum">{check.summary}</span>
        </span>
        <Icon name="chevronRight" className="m-check-chev" />
      </button>
      {open && (
        <div className="m-check-detail">
          <CheckDetail check={check} />
          {check.status === 'fail' && check.cause && (
            <div className="m-cause">
              <span className="m-k">Cause</span>
              <p>{check.cause}</p>
            </div>
          )}
          {check.status === 'fail' && check.action && (
            <div className="m-fix">
              <span className="m-k">Next action</span>
              <p>{check.action}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CheckDetail({ check }: { check: PreflightCheck }) {
  switch (check.id) {
    case 'capability': {
      const c = check.data;
      return (
        <div className="m-kv">
          <Kv label="Camera" value={`${c.cameraId} · ${c.facing} · main`} />
          <Kv label="Hardware level" value={c.hardwareLevel} />
          <Kv label="RAW support" value={c.rawSupported ? `RAW_SENSOR · ${c.rawBitDepth}-bit ${c.cfa}` : 'Not available'} tone={c.rawSupported ? 'good' : 'bad'} />
          <Kv label="Manual control" value={c.manualSensor ? 'MANUAL_SENSOR' : 'Missing'} tone={c.manualSensor ? 'good' : 'bad'} />
          <Kv label="RAW sizes" value={c.rawSizes.join(' · ')} />
          <Kv label="ISO range" value={`${c.isoRange[0]}–${c.isoRange[1]}`} />
          <Kv label="Exposure range" value={`${c.exposureRangeMs[0]}–${c.exposureRangeMs[1]} ms`} />
          <Kv label="Lens" value={c.lens} />
          <Kv label="OS build" value={c.osBuild} />
        </div>
      );
    }
    case 'readback': {
      const r = check.data;
      return (
        <div className="m-rb">
          <div className="m-rb-head">
            <span>Setting</span>
            <span>Requested</span>
            <span>Applied</span>
          </div>
          {r.rows.map((row) => (
            <div key={row.key} className={`m-rb-row ${row.ok ? '' : 'mismatch'}`}>
              <span>{row.label}</span>
              <span className="a">{row.requested}</span>
              <span className="b">{row.applied}</span>
            </div>
          ))}
        </div>
      );
    }
    case 'dark': {
      const d = check.data;
      return (
        <div className="m-kv">
          <Kv label="Dark frames" value={`${d.frames} · full scale ${d.fullScaleLsbs} LSB`} />
          <Kv label="Black level" value={`R ${d.blackLevelLsbs[0]} · G ${d.blackLevelLsbs[1]} · B ${d.blackLevelLsbs[2]} LSB`} />
          <Kv label="Pedestal" value={`${d.pedestalLsbs} LSB`} />
          <Kv label="Frame drift" value={`${d.frameDriftLsbs} LSB · limit ${CAPTURE_LIMITS.darkLevelDriftLsbs}`} tone={d.frameDriftLsbs <= CAPTURE_LIMITS.darkLevelDriftLsbs ? 'good' : 'bad'} />
          <Kv label="Noise floor" value={`${d.noiseFloorLsbs} LSB · ${d.noiseFloorPct}%`} tone={d.ok ? 'good' : 'bad'} />
        </div>
      );
    }
    case 'flicker': {
      const f = check.data;
      return (
        <>
          <BandChart r={f} />
          <div className="m-kv">
            <Kv label="Modulation" value={f.detected ? `${f.hz} Hz` : 'None found'} />
            {f.detected && <Kv label="Depth" value={`${f.modulationPct.toFixed(1)}%`} />}
            <Kv label="Exposure" value={`${f.exposureMs} ms`} />
            <Kv label="Residual ripple" value={`${f.residualPct}% · limit ${f.limitPct}%`} tone={f.ok ? 'good' : 'bad'} />
          </div>
        </>
      );
    }
    case 'linearity': {
      const l = check.data;
      return (
        <>
          <LinearityChart r={l} />
          <div className="m-kv">
            <Kv label="Exposures" value={`${l.points.length} points · 8–100 ms`} />
            <Kv label="Worst deviation" value={`${l.residualPct}%`} tone={l.ok ? 'good' : 'bad'} />
            <Kv label="Limit" value={`${l.limitPct}%`} />
          </div>
        </>
      );
    }
    case 'placement': {
      const p = check.data;
      return (
        <>
          <div className="m-view">
            <Viewfinder p={p} />
            <div className="m-view-info">
              <div className="m-kv">
                <Kv label="Center offset" value={`${p.centerOffsetPct}% · max ${CAPTURE_LIMITS.centerOffsetPct}%`} tone={p.centerOffsetPct <= CAPTURE_LIMITS.centerOffsetPct ? 'good' : 'bad'} />
                <Kv label="Tilt" value={`${p.tiltDeg}° · max ${CAPTURE_LIMITS.tiltDeg}°`} tone={p.tiltDeg <= CAPTURE_LIMITS.tiltDeg ? 'good' : 'bad'} />
                <Kv label="Coverage" value={`${p.coveragePct}% · min ${CAPTURE_LIMITS.coveragePct}%`} tone={p.coveragePct >= CAPTURE_LIMITS.coveragePct ? 'good' : 'bad'} />
                <Kv label="Room light" value={`${p.ambientLux} lux · max ${CAPTURE_LIMITS.ambientLux}`} tone={p.darkRoom ? 'good' : 'bad'} />
              </div>
            </div>
          </div>
        </>
      );
    }
  }
}

function BandChart({ r }: { r: FlickerResult }) {
  const W = 320;
  const H = 76;
  const mid = 39;
  const band = r.band.length > 0 ? r.band : Array.from({ length: 48 }, () => 0);
  const pts = band.map((v, i) => `${(10 + (i / (band.length - 1)) * (W - 20)).toFixed(1)},${(mid - v * 26).toFixed(1)}`).join(' ');
  const color = r.ok ? 'var(--ok)' : 'var(--bad)';
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="m-chart" role="img" aria-label="Banding signal across one modulation period">
      <line x1="8" x2={W - 8} y1={mid} y2={mid} stroke="rgba(255,255,255,0.08)" />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
      <text x="10" y="13" fontSize="7.5" letterSpacing="1.2" fill="rgba(255,255,255,0.42)" fontFamily={MONO}>
        {r.detected ? 'BANDING · ONE PERIOD' : 'NO PERIOD FOUND'}
      </text>
    </svg>
  );
}

function LinearityChart({ r }: { r: LinearityResult }) {
  const W = 320;
  const H = 116;
  const L = 30;
  const R = W - 14;
  const T = 22;
  const B = 90;
  const maxT = 100;
  const maxS = Math.max(...r.points.map((p) => p.signal), r.slopePerMs * 100) * 1.06;
  const x = (t: number) => L + (t / maxT) * (R - L);
  const y = (s: number) => B - (s / maxS) * (B - T);
  const fit = r.points.map((p) => `${x(p.exposureMs).toFixed(1)},${y(r.slopePerMs * p.exposureMs).toFixed(1)}`).join(' ');
  const color = r.ok ? 'var(--gold-2)' : 'var(--bad)';
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="m-chart" role="img" aria-label="RAW signal against exposure time">
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <line key={f} x1={L} x2={R} y1={B - f * (B - T)} y2={B - f * (B - T)} stroke="rgba(255,255,255,0.055)" />
      ))}
      <line x1={L} y1={B} x2={R} y2={B} stroke="rgba(255,255,255,0.2)" />
      <line x1={L} y1={T} x2={L} y2={B} stroke="rgba(255,255,255,0.2)" />
      <polyline points={fit} fill="none" stroke="var(--info)" strokeWidth="1.4" strokeDasharray="4 4" opacity="0.85" />
      {r.points.map((p) => (
        <circle key={p.exposureMs} cx={x(p.exposureMs)} cy={y(p.signal)} r="3.1" fill={color} stroke="rgba(0,0,0,0.55)" strokeWidth="0.8" />
      ))}
      <text x={L} y="14" fontSize="7.5" letterSpacing="1.2" fill="rgba(255,255,255,0.42)" fontFamily={MONO}>
        RAW SIGNAL · LINEAR FIT
      </text>
      <text x={L} y={H - 9} fontSize="8" fill="rgba(255,255,255,0.45)" fontFamily={MONO}>
        8 ms
      </text>
      <text x={R} y={H - 9} textAnchor="end" fontSize="8" fill="rgba(255,255,255,0.45)" fontFamily={MONO}>
        100 ms
      </text>
    </svg>
  );
}

function Viewfinder({ p }: { p: PlacementResult }) {
  const color = p.aligned ? 'var(--ok)' : 'var(--bad)';
  const dx = (p.centerOffsetPct / 100) * 36;
  const dy = (p.centerOffsetPct / 100) * 16;
  return (
    <svg viewBox="0 0 128 128" role="img" aria-label="Placement guide">
      <rect x="4" y="4" width="120" height="120" rx="26" fill="rgba(0,0,0,0.28)" stroke="rgba(255,255,255,0.12)" />
      <rect x="19" y="42" width="90" height="44" rx="6" fill="rgba(255,255,255,0.025)" stroke="rgba(255,255,255,0.22)" strokeDasharray="3 3" />
      <path d="M19 52v-6a4 4 0 0 1 4-4h6M99 42h6a4 4 0 0 1 4 4v6M109 76v6a4 4 0 0 1-4 4h-6M29 86h-6a4 4 0 0 1-4-4v-6" stroke="rgba(255,255,255,0.35)" strokeWidth="1.2" fill="none" strokeLinecap="round" />
      <g transform={`translate(${dx.toFixed(1)} ${dy.toFixed(1)}) rotate(${p.tiltDeg} 64 64)`}>
        <rect x="33" y="50" width="62" height="28" rx="4" fill={color} opacity="0.1" />
        <rect x="33" y="50" width="62" height="28" rx="4" fill="none" stroke={color} strokeWidth="1.8" />
      </g>
      <path d="M64 56v-5M64 77v-5M56 64h-5M77 64h-5" stroke="rgba(255,255,255,0.55)" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="64" cy="64" r="2" fill="var(--gold)" />
      <text x="64" y="115" textAnchor="middle" fontSize="7" letterSpacing="1.5" fill="rgba(255,255,255,0.42)" fontFamily={MONO}>
        LIVE GUIDE
      </text>
    </svg>
  );
}
