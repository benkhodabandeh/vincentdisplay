import { useEffect, useMemo, useRef, useState } from 'react';
import { gamutCoverage } from '../core/color';
import {
  TARGETS,
  createAnchor,
  findDisplay,
  findPhone,
  runSession,
  type SessionProgress,
  type SessionResult,
} from '../core/session';
import { VIRTUAL_DISPLAYS, VIRTUAL_PHONES, type AnchorProfile, type TrustLevel } from '../core/simulator';
import type { TargetSpec } from '../core/targets';
import { Chip, Note, SelectDot, Spinner } from './common';
import { Icon } from './icons';
import { ResultsView } from './results';
import { findAnchor, type Prefs } from './store';
import { cssRgb, sleep } from './util';

type Step = 'display' | 'target' | 'trust' | 'run' | 'result';

const STEPS = ['Display', 'Target', 'Anchor', 'Session'];
const STEP_INDEX: Record<Step, number> = { display: 0, target: 1, trust: 2, run: 3, result: 3 };

const TIMELINE_AB = [
  { id: 'warmup', title: 'Warm-up', desc: 'White repeatability over 10 reads' },
  { id: 'preflight', title: 'Phone preflight', desc: 'Dark frames, flicker, linearity, placement' },
  { id: 'premeasure', title: 'Pre-measure', desc: 'Primaries, white, black, ramps and gray patches' },
  { id: 'before', title: 'Before-state', desc: 'Verification set measured before correction' },
  { id: 'solve', title: 'Solve correction', desc: 'Display model → 3D LUT and white-point gains' },
  { id: 'apply', title: 'Apply', desc: 'Install the correction on the display' },
  { id: 'verify', title: 'Verify', desc: 'Independent patches read after correction' },
  { id: 'gates', title: 'Quality gates', desc: 'Check every limit and sign the report' },
];

const TIMELINE_C = [
  { id: 'warmup', title: 'Warm-up', desc: 'White repeatability check' },
  { id: 'preflight', title: 'Phone preflight', desc: 'Dark frames, flicker, linearity' },
  { id: 'premeasure', title: 'Pre-measure', desc: 'Primaries, white, black, ramps and gray patches through the camera' },
  { id: 'diagnostic', title: 'Tone diagnostic', desc: 'Black-subtracted gray tone, channel tone and additivity check' },
];

const LEVELS: Array<{ id: TrustLevel; title: string; desc: string; claim: string }> = [
  {
    id: 'A',
    title: 'Reference-anchored',
    desc: 'A spectroradiometer measured this phone, lens, display and mode once. The anchor matrix makes absolute readings possible.',
    claim: 'May claim: absolute white point, gamut, luminance and ΔE relative to the reference.',
  },
  {
    id: 'B',
    title: 'Spectrally modelled',
    desc: 'The phone spectral sensitivity and a spectral file for this display technology set the matrix.',
    claim: 'May claim: estimated accuracy with a stated uncertainty. Never called certified.',
  },
  {
    id: 'C',
    title: 'Unanchored · Diagnostic',
    desc: 'Phone only. Shows the black-subtracted tone curve shape relative to the display native white. Channel tone comes from each channel\'s own ramp; channel ratios compare each channel with its own full drive.',
    claim: 'May claim: relative tone and, only when the full-drive additivity check passes, per-channel tone balance, plus a profile built from the measured curves. No ΔE, no nits, no white point, no gamut.',
  },
];

function curveName(t: TargetSpec): string {
  switch (t.curve) {
    case 'srgb':
      return 'sRGB piecewise';
    case 'gamma':
      return `gamma ${t.gamma}`;
    case 'bt1886':
      return 'BT.1886';
    case 'pq':
      return 'PQ · ST 2084';
    case 'hlg':
      return 'BT.2100 HLG';
  }
}

interface RunState {
  stage: string;
  stageIdx: number;
  totalStages: number;
  done: number;
  total: number;
  patchLabel: string;
  signal?: [number, number, number];
  live?: SessionProgress['live'];
  stageLabel: string;
}

const BLANK_RUN: RunState = { stage: 'warmup', stageIdx: 0, totalStages: 8, done: 0, total: 1, patchLabel: '', stageLabel: 'Starting' };

export function Calibrate({
  anchors,
  onAnchor,
  onReport,
  prefs,
  presetDisplayId,
  onPresetUsed,
  notify,
}: {
  anchors: AnchorProfile[];
  onAnchor: (a: AnchorProfile) => void;
  onReport: (r: SessionResult) => void;
  prefs: Prefs;
  presetDisplayId: string | null;
  onPresetUsed: () => void;
  notify: (msg: string, tone?: 'ok' | 'bad') => void;
}) {
  const [step, setStep] = useState<Step>('display');
  const [displayId, setDisplayId] = useState(VIRTUAL_DISPLAYS[0].id);
  const [phoneId, setPhoneId] = useState(VIRTUAL_PHONES[0].id);
  const [targetId, setTargetId] = useState('srgb');
  const [luminance, setLuminance] = useState(100);
  const [level, setLevel] = useState<TrustLevel>('A');
  const [anchorBusy, setAnchorBusy] = useState<'A' | 'B' | null>(null);
  const [run, setRun] = useState<RunState>(BLANK_RUN);
  const [result, setResult] = useState<SessionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const token = useRef(0);

  useEffect(() => {
    if (!presetDisplayId) return;
    setDisplayId(presetDisplayId);
    setResult(null);
    setError(null);
    setStep('target');
    onPresetUsed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetDisplayId]);

  useEffect(() => {
    document.getElementById('vd-content')?.scrollTo({ top: 0 });
  }, [step]);

  const display = findDisplay(displayId)!;
  const phone = findPhone(phoneId)!;
  const target = TARGETS.find((t) => t.id === targetId)!;
  const anchor = findAnchor(anchors, phoneId, displayId, level);
  const timeline = level === 'C' ? TIMELINE_C : TIMELINE_AB;

  const expectedCoverage = useMemo(() => {
    if (target.hdr) return null;
    return gamutCoverage(
      [display.native.red, display.native.green, display.native.blue],
      [target.primaries.red, target.primaries.green, target.primaries.blue],
    );
  }, [display, target]);

  const makeAnchor = async (kind: 'A' | 'B') => {
    setAnchorBusy(kind);
    await sleep(prefs.pace === 'fast' ? 400 : 1200);
    const a = createAnchor(phone, display, kind);
    onAnchor(a);
    setAnchorBusy(null);
    notify(`Level ${kind} anchor validated on ${a.validation.patches} unseen patches`, 'ok');
  };

  const start = async () => {
    const myToken = ++token.current;
    const tickMs = prefs.pace === 'fast' ? 5 : 16;
    const stageMs = prefs.pace === 'fast' ? 110 : 420;
    setError(null);
    setResult(null);
    setRun({ ...BLANK_RUN, totalStages: timeline.length });
    setStep('run');
    try {
      const res = await runSession({
        displayId,
        phoneId,
        targetId,
        targetLuminance: luminance,
        level,
        anchor: level === 'C' ? null : anchor,
        emit: async (e) => {
          if (myToken !== token.current) return;
          if (e.type === 'stage') {
            const idx = Math.max(0, timeline.findIndex((t) => t.id === e.stage));
            setRun((s) => ({
              ...s,
              stage: e.stage,
              stageIdx: idx < 0 ? 0 : idx,
              totalStages: timeline.length,
              done: 0,
              total: 1,
              patchLabel: '',
              live: undefined,
              stageLabel: e.label,
            }));
            await sleep(stageMs);
          } else if (e.type === 'tick') {
            const idx = Math.max(0, timeline.findIndex((t) => t.id === e.stage));
            setRun((s) => ({
              ...s,
              stage: e.stage,
              stageIdx: idx < 0 ? 0 : idx,
              totalStages: timeline.length,
              done: e.done ?? 0,
              total: e.total ?? 1,
              patchLabel: e.patchLabel ?? '',
              signal: e.signal,
              live: e.live,
            }));
            await sleep(tickMs);
          }
        },
      });
      if (myToken !== token.current) return;
      setResult(res);
      onReport(res);
      setStep('result');
    } catch (err) {
      if (myToken !== token.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setStep('trust');
    }
  };

  const reset = () => {
    token.current++;
    setResult(null);
    setError(null);
    setRun(BLANK_RUN);
    setStep('display');
  };

  /* ------------------------------------------------------------ */
  /* Result view                                                   */
  /* ------------------------------------------------------------ */
  if (step === 'result' && result) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Session report</div>
            <h1 className="display">
              {result.verdict === 'pass' ? (
                <>
                  A display <em>in tune.</em>
                </>
              ) : result.verdict === 'fail' ? (
                <>
                  Honest about the <em>limits.</em>
                </>
              ) : (
                <>
                  A diagnostic <em>reading.</em>
                </>
              )}
            </h1>
          </div>
          <div className="steps">
            {STEPS.map((s, i) => (
              <span key={s} className={`step-pill ${i === 3 ? 'active' : 'done'}`}>
                <span className="n">{i < 3 ? <Icon name="check" width={10} height={10} strokeWidth={2.6} /> : 4}</span>
                {s}
              </span>
            ))}
          </div>
        </div>
        <ResultsView result={result} onNew={reset} notify={notify} />
      </div>
    );
  }

  /* ------------------------------------------------------------ */
  /* Running view                                                  */
  /* ------------------------------------------------------------ */
  if (step === 'run') {
    const fraction = run.total > 1 ? run.done / run.total : ['solve', 'apply'].includes(run.stage) ? 1 : 0.4;
    const overall = Math.min(100, ((run.stageIdx + fraction) / Math.max(1, run.totalStages)) * 100);
    const swatch = run.signal ? cssRgb(run.signal[0], run.signal[1], run.signal[2]) : 'transparent';
    const dE = run.live?.dE;
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Live session</div>
            <h1 className="display">
              Measuring, <em>quietly.</em>
            </h1>
            <p className="lede">
              {display.name} → {target.name} at {luminance} cd/m² · Phone: {phone.name} · {level === 'C' ? 'Level C diagnostic' : `Level ${level} anchor`}
            </p>
          </div>
          <Chip tone="gold" pulse>
            Running
          </Chip>
        </div>
        <div className="run-grid">
          <div className="card timeline">
            {timeline.map((t, i) => {
              const state = i < run.stageIdx ? 'done' : i === run.stageIdx ? 'current' : '';
              return (
                <div key={t.id} className={`tl-item ${state}`}>
                  <span className="tl-icon">
                    {state === 'done' ? <Icon name="check" strokeWidth={2.6} /> : state === 'current' ? <Icon name="refresh" strokeWidth={2.2} /> : <span style={{ width: 5, height: 5, borderRadius: '50%', background: 'currentColor' }} />}
                  </span>
                  <div className="tl-body">
                    <div className="tl-title">{t.title}</div>
                    <div className="tl-desc">{t.desc}</div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="card monitor">
            <div className="monitor-head">
              <h3>Live monitor</h3>
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>
                {Math.round(overall)}%
              </span>
            </div>
            <div className="progress">
              <div className="progress-bar" style={{ width: `${overall}%` }} />
            </div>
            <div className="stage-log">
              <span>{run.stageLabel || 'Preparing'}</span>
              {run.total > 1 && (
                <span className="mono">
                  {run.done}/{run.total}
                </span>
              )}
            </div>
            <div className="monitor-body">
              <div className="swatch-wrap">
                <div className="swatch" style={{ background: swatch }} />
                <div className="swatch-label">
                  <span>{run.patchLabel || '—'}</span>
                  <span>{run.signal ? run.signal.map((v) => v.toFixed(2)).join(' ') : ''}</span>
                </div>
              </div>
              <div className="readouts">
                <div className="readout big">
                  <div className="k">Color error · ΔE*00</div>
                  <div className="v" style={{ color: dE === undefined ? 'var(--text)' : dE <= 1.5 ? 'var(--ok)' : dE <= 3 ? 'var(--warn)' : 'var(--bad)' }}>
                    {dE === undefined ? '—' : dE.toFixed(2)}
                  </div>
                </div>
                <div className="readout">
                  <div className="k">Reading Y</div>
                  <div className="v">
                    {run.live?.xyz ? run.live.xyz[1].toFixed(2) : '—'}
                    <small>cd/m²</small>
                  </div>
                </div>
                <div className="readout">
                  <div className="k">Target Y</div>
                  <div className="v">
                    {run.live?.target ? run.live.target[1].toFixed(2) : '—'}
                    <small>cd/m²</small>
                  </div>
                </div>
              </div>
            </div>
            <Note icon="info">
              Simulated hardware: the virtual display and virtual RAW camera follow the blueprint model. Patches are read in RAW; exposure stays
              fixed and dark patches use a longer exposure.
            </Note>
          </div>
        </div>
      </div>
    );
  }

  /* ------------------------------------------------------------ */
  /* Wizard steps                                                  */
  /* ------------------------------------------------------------ */
  const idx = STEP_INDEX[step];
  const peak = display.peak;
  const lumHigh = luminance > peak;
  const canStart = !(level !== 'C' && !anchor) && !anchorBusy;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">New calibration</div>
          <h1 className="display">
            Set up the <em>session.</em>
          </h1>
        </div>
        <div className="steps">
          {STEPS.map((s, i) => (
            <span key={s} className={`step-pill ${i === idx ? 'active' : i < idx ? 'done' : ''}`}>
              <span className="n">{i < idx ? <Icon name="check" width={10} height={10} strokeWidth={2.6} /> : i + 1}</span>
              {s}
            </span>
          ))}
        </div>
      </div>

      <div className="wizard-grid">
        <div className="wizard-main">
          {error && (
            <Note tone="bad" icon="alert">
              {error}
            </Note>
          )}

          {step === 'display' && (
            <>
              <div className="card pad">
                <div className="panel-head">
                  <div>
                    <h3>Choose the display</h3>
                    <p>Virtual displays come from the simulator. Each one has its own panel technology, gamma, black level and brightness limiting.</p>
                  </div>
                  <Chip tone="info">Simulated</Chip>
                </div>
                <div className="choose-grid">
                  {VIRTUAL_DISPLAYS.map((d) => (
                    <button key={d.id} className={`choice ${d.id === displayId ? 'selected' : ''}`} onClick={() => setDisplayId(d.id)}>
                      <div className="title">
                        <span>{d.name}</span>
                        <SelectDot on={d.id === displayId} />
                      </div>
                      <div className="desc">
                        {d.size} · {d.connection}
                      </div>
                      <div className="tags">
                        <Chip tone={d.id === displayId ? 'gold' : 'muted'}>{d.technology}</Chip>
                        <Chip tone="muted">{d.refreshHz} Hz</Chip>
                        <Chip tone="muted">{d.bitDepth}-bit</Chip>
                        <Chip tone="muted">{d.peak} cd/m²</Chip>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
              <div className="card pad">
                <div className="panel-head">
                  <div>
                    <h3>Measurement phone</h3>
                    <p>The camera captures RAW only, with auto exposure, auto white balance and autofocus off.</p>
                  </div>
                </div>
                <div className="choose-grid">
                  {VIRTUAL_PHONES.map((p) => (
                    <button key={p.id} className={`choice ${p.id === phoneId ? 'selected' : ''}`} onClick={() => setPhoneId(p.id)}>
                      <div className="title">
                        <span>{p.name}</span>
                        <SelectDot on={p.id === phoneId} />
                      </div>
                      <div className="desc">
                        {p.lens} · {p.sensor} · ISO {p.iso}
                      </div>
                      <div className="tags">
                        <Chip tone="muted">{p.exposureMs} ms</Chip>
                        <Chip tone="muted">CFA RGGB</Chip>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {step === 'target' && (
            <>
              <div className="card pad">
                <div className="panel-head">
                  <div>
                    <h3>Pick a color target</h3>
                    <p>SDR targets are solved in this build. HDR10 and HLG need the HDR render path and arrive in v0.2.</p>
                  </div>
                </div>
                <div className="choose-grid">
                  {TARGETS.map((t) => {
                    const selected = !t.hdr && t.id === targetId;
                    return (
                      <button
                        key={t.id}
                        className={`choice ${selected ? 'selected' : ''} ${t.hdr ? 'disabled' : ''}`}
                        disabled={t.hdr}
                        onClick={() => {
                          setTargetId(t.id);
                          setLuminance(t.luminance);
                        }}
                      >
                        <div className="title">
                          <span>{t.name}</span>
                          {t.hdr ? <Chip tone="muted">v0.2</Chip> : <SelectDot on={selected} />}
                        </div>
                        <div className="desc">{t.description}</div>
                        <div className="tags">
                          <Chip tone="muted">{t.whiteName}</Chip>
                          <Chip tone="muted">{curveName(t)}</Chip>
                          <Chip tone="muted">{t.luminanceHint}</Chip>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="card pad">
                <div className="panel-head" style={{ marginBottom: 10 }}>
                  <div>
                    <h3>White luminance</h3>
                    <p>
                      Target white level for {target.name}. Recommended: {target.luminanceHint}. The panel native white is {peak} cd/m².
                    </p>
                  </div>
                </div>
                <div className="slider-row">
                  <input
                    type="range"
                    min={40}
                    max={300}
                    step={1}
                    value={luminance}
                    style={{ ['--fill' as string]: `${((luminance - 40) / 260) * 100}%` }}
                    onChange={(e) => setLuminance(Number(e.target.value))}
                  />
                  <div className="lum-value">
                    {luminance}
                    <small>cd/m²</small>
                  </div>
                </div>
                <div className="stack" style={{ gap: 10, marginTop: 16 }}>
                  {expectedCoverage !== null && (
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <Chip tone={expectedCoverage >= 0.995 ? 'ok' : 'warn'}>
                        {expectedCoverage >= 0.995 ? 'Expected: full gamut coverage' : `Expected: limited · ${(expectedCoverage * 100).toFixed(1)}% of ${target.name}`}
                      </Chip>
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>From the panel model. Verified again from measured primaries in the session.</span>
                    </div>
                  )}
                  {lumHigh && (
                    <Note tone="warn" icon="alert">
                      {luminance} cd/m² is above the {display.name} peak of {peak} cd/m². The correction will clamp to what the panel reaches, and the
                      white-luminance gate will fail. Pick {Math.min(peak, 300)} cd/m² or lower to pass.
                    </Note>
                  )}
                  {expectedCoverage !== null && expectedCoverage < 0.995 && (
                    <Note icon="info">
                      Calibration cannot create colors the panel lacks. Out-of-gamut target colors are mapped toward neutral, and the color-set gate may fail
                      on saturated patches.
                    </Note>
                  )}
                </div>
              </div>
            </>
          )}

          {step === 'trust' && (
            <>
              <div className="stack" style={{ gap: 10 }}>
                {LEVELS.map((l) => (
                  <button key={l.id} className={`choice ${level === l.id ? 'selected' : ''}`} onClick={() => setLevel(l.id)}>
                    <div className="title">
                      <span className="row" style={{ gap: 12 }}>
                        <span className="level-letter" style={{ fontSize: 28, color: l.id === 'A' ? 'var(--gold-2)' : l.id === 'B' ? 'var(--info)' : 'var(--violet)' }}>
                          {l.id}
                        </span>
                        {l.title}
                      </span>
                      <SelectDot on={level === l.id} />
                    </div>
                    <div className="desc">{l.desc}</div>
                    <div className="desc" style={{ color: 'var(--text-3)' }}>
                      {l.claim}
                    </div>
                  </button>
                ))}
              </div>

              {level !== 'C' && !anchor && (
                <div className="card pad">
                  <div className="panel-head">
                    <div>
                      <h3>No Level {level} anchor for this pair</h3>
                      <p>
                        {level === 'A'
                          ? 'An anchor is a 3×3 matrix measured once against a spectroradiometer for this exact phone, lens, display and mode.'
                          : 'A spectral model builds the matrix from the phone sensitivity and a display spectral file.'}
                      </p>
                    </div>
                  </div>
                  <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
                    <button className="btn primary" disabled={anchorBusy !== null} onClick={() => makeAnchor(level)}>
                      {anchorBusy === level ? <Spinner /> : <Icon name="shield" />}
                      {anchorBusy === level ? 'Characterizing and validating…' : `Run simulated ${level === 'A' ? 'reference' : 'spectral model'} session`}
                    </button>
                    <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>Takes about a second. The matrix is validated on 24 unseen patches.</span>
                  </div>
                </div>
              )}

              {level !== 'C' && anchor && (
                <div className="card pad anchor-card">
                  <div className="panel-head" style={{ marginBottom: 0 }}>
                    <div>
                      <h3>{level === 'A' ? 'Reference anchor' : 'Spectral model anchor'}</h3>
                      <p>
                        {anchor.instrument} · {anchor.displayName} · {anchor.phoneName}
                      </p>
                    </div>
                    <Chip tone="ok">Validated</Chip>
                  </div>
                  <div className="anchor-metrics">
                    <div className="anchor-metric">
                      <div className="k">Avg ΔE · unseen</div>
                      <div className="v" style={{ color: anchor.validation.avgDE <= 1 ? 'var(--ok)' : 'var(--bad)' }}>
                        {anchor.validation.avgDE.toFixed(2)}
                      </div>
                    </div>
                    <div className="anchor-metric">
                      <div className="k">Max ΔE · unseen</div>
                      <div className="v" style={{ color: anchor.validation.maxDE <= 2 ? 'var(--ok)' : 'var(--bad)' }}>
                        {anchor.validation.maxDE.toFixed(2)}
                      </div>
                    </div>
                    <div className="anchor-metric">
                      <div className="k">Uncertainty</div>
                      <div className="v">±{anchor.uncertaintyDE.toFixed(2)}</div>
                    </div>
                  </div>
                  <div className="row between" style={{ gap: 12, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, color: 'var(--text-3)', flex: 1, minWidth: 220 }}>{anchor.note}</span>
                    <button className="btn subtle sm" disabled={anchorBusy !== null} onClick={() => makeAnchor(anchor.level)}>
                      {anchorBusy === anchor.level ? <Spinner size={13} /> : <Icon name="refresh" />}
                      Re-run anchor
                    </button>
                  </div>
                </div>
              )}

              {level === 'C' && (
                <Note tone="warn" icon="alert">
                  Level C is a diagnostic mode. The session measures the black-subtracted tone curve relative to native white only. It does not report ΔE,
                  cd/m², white point or gamut. It can export a Level C profile built from the measured gray tone curve, plus per-channel curves only when the full-drive
                  additivity check passes (otherwise all three channels use the gray curve).
                </Note>
              )}
            </>
          )}
        </div>

        <aside className="wizard-side">
          <div className="card summary">
            <h4>Session summary</h4>
            <div className="summary-row">
              <span className="k">Display</span>
              <span className="v">
                {display.name}
                <div style={{ fontSize: 11.5, color: 'var(--text-3)', fontWeight: 400 }}>{display.technology}</div>
              </span>
            </div>
            <div className="summary-row">
              <span className="k">Phone</span>
              <span className="v">{phone.name}</span>
            </div>
            <div className="summary-row">
              <span className="k">Target</span>
              <span className="v">
                {target.name}
                <div style={{ fontSize: 11.5, color: 'var(--text-3)', fontWeight: 400 }}>
                  {target.whiteName} · {curveName(target)}
                </div>
              </span>
            </div>
            <div className="summary-row">
              <span className="k">White luminance</span>
              <span className="v mono">{luminance} cd/m²</span>
            </div>
            <div className="summary-row">
              <span className="k">Trust level</span>
              <span className="v">Level {level}</span>
            </div>
            <div style={{ marginTop: 6 }}>
              <Note icon="cpu">All readings come from the built-in simulator in this build.</Note>
            </div>
          </div>
          <div className="card pad" style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              className="btn primary lg"
              disabled={!canStart || step !== 'trust'}
              onClick={start}
              title={step !== 'trust' ? 'Continue to the anchor step first' : undefined}
            >
              <Icon name="play" /> Start calibration
            </button>
            <div className="row" style={{ gap: 8 }}>
              <button
                className="btn subtle"
                style={{ flex: 1 }}
                onClick={() => {
                  setError(null);
                  setStep(step === 'display' ? 'display' : step === 'target' ? 'display' : 'target');
                }}
                disabled={step === 'display'}
              >
                <Icon name="arrowLeft" /> Back
              </button>
              {step !== 'trust' ? (
                <button className="btn primary" style={{ flex: 1 }} onClick={() => setStep(step === 'display' ? 'target' : 'trust')}>
                  Continue <Icon name="arrowRight" />
                </button>
              ) : (
                <button
                  className="btn subtle"
                  style={{ flex: 1 }}
                  onClick={() => setStep('target')}
                >
                  <Icon name="arrowLeft" /> Target
                </button>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
