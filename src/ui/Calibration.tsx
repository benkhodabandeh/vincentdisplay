import { useCallback, useEffect, useRef, useState } from 'react';
import { COLOUR_PATCHES, runColourSession, type ColourProgress } from '../core/colour-session';
import type { ColourReport } from '../core/camera-colour';
import { anchorFromDiscovery, assumedAnchor, type DisplayAnchor } from '../core/display-anchor';
import {
  LIVE_LIMITS,
  runLiveSession,
  type LinkStatus,
  type LiveDisplay,
  type LiveHello,
  type LiveProgress,
  type LiveTransport,
  type UsbSetupResult,
} from '../core/live';
import {
  buildCalibrationRecord,
  buildVerificationReport,
  calibratedBaseName,
  calibrationTargetChoices,
  targetCurveLabel,
  xyText,
  type CalibrationRecord,
  type VerificationReport,
} from '../core/calibration';
import { TARGETS } from '../core/session';
import { Chip, Note, SelectDot, Spinner } from './common';
import { CalibrationPanel } from './CalibrationPanel';
import { ColourReportView } from './ColourReportView';
import { Icon } from './icons';
import { PlacementGuide } from './PlacementGuide';
import { latestCalibrationFor } from './store';
import { cssRgb, fmtDateTime, sleep } from './util';

type Step = 'setup' | 'run' | 'result' | 'verify';
type Mode = 'calibrate' | 'verify';

const TARGET_CHOICES = calibrationTargetChoices();
const PASSES = 2;
const MONO: React.CSSProperties = { fontFamily: 'JetBrains Mono Variable, monospace', fontSize: 12, color: 'var(--text-3)' };

interface RunState {
  phase: 'prepare' | 'tone' | 'colour' | 'solve' | 'done';
  index: number;
  total: number;
  patchLabel: string;
  signal: [number, number, number];
  exposureMs?: number;
  message?: string;
  log: string[];
}

const BLANK_RUN: RunState = { phase: 'prepare', index: 0, total: 0, patchLabel: '', signal: [0, 0, 0], log: [] };

export function Calibration({
  calibrations,
  onCalibration,
  presetDisplayId,
  onPresetUsed,
  notify,
}: {
  calibrations: CalibrationRecord[];
  onCalibration: (record: CalibrationRecord) => void;
  presetDisplayId?: number | null;
  onPresetUsed?: () => void;
  notify: (msg: string, tone?: 'ok' | 'bad' | 'info') => void;
}) {
  const [step, setStep] = useState<Step>('setup');
  const [displays, setDisplays] = useState<LiveDisplay[]>([]);
  const [displayId, setDisplayId] = useState<number | null>(null);
  const [link, setLink] = useState<LinkStatus | null>(null);
  const [linkBusy, setLinkBusy] = useState<'usb' | 'connect' | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<DisplayAnchor | null>(null);
  const [anchorInfo, setAnchorInfo] = useState<string | null>(null);
  const [anchorLoading, setAnchorLoading] = useState(false);
  const [placed, setPlaced] = useState(false);
  const [targetId, setTargetId] = useState('srgb');
  const [mode, setMode] = useState<Mode>('calibrate');
  const [error, setError] = useState<string | null>(null);
  const [rampNote, setRampNote] = useState<string | null>(null);
  const [run, setRun] = useState<RunState>(BLANK_RUN);
  const [record, setRecord] = useState<CalibrationRecord | null>(null);
  const [colour, setColour] = useState<ColourReport | null>(null);
  const [verification, setVerification] = useState<VerificationReport | null>(null);
  const [savedRecord, setSavedRecord] = useState<CalibrationRecord | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadDisplays = useCallback(async () => {
    const api = window.vincent;
    if (!api) return;
    try {
      const list = await api.getDisplays();
      setDisplays(list);
      setDisplayId((cur) => {
        if (cur !== null && list.some((d) => d.id === cur)) return cur;
        if (presetDisplayId != null && list.some((d) => d.id === presetDisplayId)) return presetDisplayId;
        return (list.find((d) => d.primary) ?? list[0])?.id ?? null;
      });
    } catch {
      setDisplays([]);
    }
  }, [presetDisplayId]);

  const refreshLink = useCallback(async () => {
    const api = window.vincent;
    if (!api) return;
    try {
      setLink(await api.linkStatus());
    } catch {
      // The page stays usable even if the status call fails.
    }
  }, []);

  const loadAnchor = useCallback(async () => {
    const api = window.vincent;
    setAnchorLoading(true);
    try {
      if (!api) {
        setAnchor(assumedAnchor('srgb'));
        setAnchorInfo('No display discovery is available in this window. Assuming sRGB primaries and D65 white.');
        return;
      }
      const discovery = await api.getDisplayAnchor();
      if (!discovery.ok) {
        setAnchor(assumedAnchor('srgb'));
        setAnchorInfo(`Display discovery failed (${discovery.error || 'unknown error'}). Assuming sRGB primaries and D65 white.`);
        return;
      }
      const a = anchorFromDiscovery(discovery);
      if (!a) {
        setAnchor(assumedAnchor('srgb'));
        setAnchorInfo('No factory ICC profile or EDID was found for this display. The estimate assumes sRGB primaries and D65 white.');
        return;
      }
      setAnchor(a);
      setAnchorInfo(null);
    } catch (e) {
      setAnchor(assumedAnchor('srgb'));
      setAnchorInfo(`Display discovery failed (${e instanceof Error ? e.message : String(e)}). Assuming sRGB primaries and D65 white.`);
    } finally {
      setAnchorLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDisplays();
    void refreshLink();
    void loadAnchor();
  }, [loadDisplays, refreshLink, loadAnchor]);

  useEffect(() => {
    const t = window.setInterval(() => {
      if (linkBusy === null) void refreshLink();
    }, 2000);
    return () => window.clearInterval(t);
  }, [refreshLink, linkBusy]);

  useEffect(() => {
    if (presetDisplayId == null) return;
    setDisplayId(presetDisplayId);
    setStep('setup');
    onPresetUsed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetDisplayId]);

  useEffect(() => {
    document.getElementById('vd-content')?.scrollTo({ top: 0 });
  }, [step]);

  const display = displays.find((d) => d.id === displayId) ?? null;
  const target = TARGETS.find((t) => t.id === targetId) ?? null;
  const hello: LiveHello | null = link?.hello ?? null;
  const caps = hello?.capabilities ?? {};
  const connected = Boolean(link?.connected && hello);
  const rawOk = Boolean(caps.rawSupported && caps.manualSensor);
  const ready = Boolean(display && anchor && connected && rawOk);
  const canStart = ready && placed && Boolean(target);
  const baseline = display ? latestCalibrationFor(calibrations, String(display.id), display.label) : null;

  const setupLink = async () => {
    const api = window.vincent;
    if (!api || linkBusy) return;
    setLinkBusy('usb');
    setLinkError(null);
    const usb: UsbSetupResult = await api.usbSetup();
    if (!usb.ok) {
      setLinkBusy(null);
      setLinkError(usb.error || 'The USB link could not be set up.');
      await refreshLink();
      notify('USB link setup failed.', 'bad');
      return;
    }
    setLinkBusy('connect');
    const res = await api.linkConnect();
    setLinkBusy(null);
    await refreshLink();
    if (!res.ok) {
      setLinkError(res.error || 'The phone did not answer.');
      notify('The phone did not answer.', 'bad');
      return;
    }
    notify(`Phone connected: ${res.hello?.device ?? 'phone'}`, 'ok');
  };

  const connectOnly = async () => {
    const api = window.vincent;
    if (!api || linkBusy) return;
    setLinkBusy('connect');
    setLinkError(null);
    const res = await api.linkConnect();
    setLinkBusy(null);
    await refreshLink();
    if (!res.ok) {
      setLinkError(res.error || 'The phone did not answer.');
      notify('The phone did not answer.', 'bad');
      return;
    }
    notify(`Phone connected: ${res.hello?.device ?? 'phone'}`, 'ok');
  };

  const disconnect = async () => {
    const api = window.vincent;
    if (!api) return;
    await api.linkDisconnect();
    await refreshLink();
  };

  const start = async (runMode: Mode) => {
    const api = window.vincent;
    const d = displays.find((x) => x.id === displayId);
    const t = TARGETS.find((x) => x.id === targetId);
    if (!api || !d || !t || !anchor) return;
    const verifyTargetId = runMode === 'verify' && baseline ? baseline.targetId : t.id;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setError(null);
    setRampNote(null);
    setRecord(null);
    setColour(null);
    setVerification(null);
    setRun(BLANK_RUN);
    setStep('run');
    try {
      // Verify mode keeps the installed Windows calibration curve, so the
      // session measures the display through the profile the user turned on.
      const opened = await api.patchOpen(d.id, { keepRamp: runMode === 'verify' });
      if (!opened.ok) throw new Error(opened.error || 'The patch window could not open on the selected display.');
      if (runMode === 'calibrate' && opened.ramp && (!opened.ramp.identity || opened.ramp.error)) {
        setRampNote(
          `Windows gamma ramp check: ${opened.ramp.error || 'the identity gamma ramp was not confirmed by read-back'}. A display calibration curve may still be active during this session, so the measured colours can include it.`,
        );
      }
      await sleep(700);
      const transport: LiveTransport = {
        hello: async () => {
          const status = await api.linkStatus();
          if (status.connected && status.hello) return status.hello;
          const res = await api.linkConnect();
          if (!res.ok || !res.hello) throw new Error(res.error || 'The phone did not answer. Check the USB link and try again.');
          return res.hello;
        },
        request: (msg) => api.linkMeasure(msg),
        end: async () => {
          await api.linkEnd();
        },
      };
      const showPatch = async (signal: [number, number, number]) => {
        await api.patchSet({ r: signal[0], g: signal[1], b: signal[2] });
      };
      const pushLog = (line: string) => {
        if (ctrl.signal.aborted) return;
        setRun((cur) => ({ ...cur, log: [...cur.log.slice(-60), line] }));
      };

      // 1. Tone diagnostic (Level C): gray ramp + per-channel ramps.
      const toneTransport: LiveTransport = { ...transport, end: async () => {} };
      const tone = await runLiveSession({
        transport: toneTransport,
        display: d,
        targetId: runMode === 'verify' ? verifyTargetId : t.id,
        showPatch,
        onProgress: (p: LiveProgress) => {
          if (ctrl.signal.aborted) return;
          setRun((cur) => ({
            ...cur,
            phase: p.phase === 'measure' ? 'tone' : p.phase === 'solve' ? 'solve' : cur.phase,
            index: p.index,
            total: p.total || cur.total,
            patchLabel: p.patch?.label ?? cur.patchLabel,
            signal: p.patch ? [p.patch.r, p.patch.g, p.patch.b] : cur.signal,
            exposureMs: p.exposureMs ?? cur.exposureMs,
            message: p.message,
          }));
        },
        log: pushLog,
        signal: ctrl.signal,
      });

      // 2. Colour estimate (Level B): white, primaries, secondaries and grays.
      setRun((cur) => ({ ...cur, phase: 'colour', index: 0, total: COLOUR_PATCHES.length * PASSES, message: 'Starting the colour estimate' }));
      const colourReport = await runColourSession({
        transport,
        anchor,
        showPatch: async (signal) => showPatch(signal),
        onProgress: (p: ColourProgress) => {
          if (ctrl.signal.aborted) return;
          setRun((cur) => ({
            ...cur,
            phase: p.phase === 'measure' ? 'colour' : p.phase === 'solve' ? 'solve' : cur.phase,
            index: p.index,
            total: p.total || cur.total,
            patchLabel: p.patch?.label ?? cur.patchLabel,
            signal: p.patch ? [p.patch.signal[0], p.patch.signal[1], p.patch.signal[2]] : cur.signal,
            exposureMs: p.exposureMs ?? cur.exposureMs,
            message: p.message,
          }));
        },
        log: pushLog,
        signal: ctrl.signal,
        passes: PASSES,
      });
      setColour(colourReport);

      if (runMode === 'verify') {
        const base = latestCalibrationFor(calibrations, String(d.id), d.label);
        const report = buildVerificationReport(tone, colourReport, verifyTargetId, base);
        if (!report) throw new Error('The verification report could not be built from this session.');
        setVerification(report);
        setStep('verify');
        notify(report.pass ? 'Verification passed.' : 'Verification finished: check the failed items.', report.pass ? 'ok' : 'bad');
      } else {
        const rec = buildCalibrationRecord({
          displayId: String(d.id),
          displayName: d.label,
          targetId: t.id,
          anchorLabel: anchor.sourceLabel,
          tone,
          colour: colourReport,
        });
        setRecord(rec);
        setSavedRecord(rec);
        onCalibration(rec);
        setStep('result');
        notify(colourReport.trusted ? 'Calibration saved.' : 'Calibration saved, but the colour estimate did not pass validation.', colourReport.trusted ? 'ok' : 'bad');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const cancelled = ctrl.signal.aborted || /cancelled/i.test(msg);
      setError(cancelled ? 'Session cancelled. Nothing was saved.' : msg);
      setRampNote(null);
      setRun(BLANK_RUN);
      setStep('setup');
      notify(cancelled ? 'Session cancelled.' : 'Session stopped. Read the message on screen.', cancelled ? 'ok' : 'bad');
      await refreshLink();
    } finally {
      abortRef.current = null;
      try {
        await api.patchSet({ r: 0, g: 0, b: 0 });
        await api.patchClose();
      } catch {
        // The patch window may already be closed.
      }
    }
  };

  const reset = () => {
    abortRef.current?.abort();
    setRecord(null);
    setColour(null);
    setVerification(null);
    setError(null);
    setRampNote(null);
    setRun(BLANK_RUN);
    setStep('setup');
    void refreshLink();
  };

  /* ------------------------------------------------------------ */
  /* Calibration result                                            */
  /* ------------------------------------------------------------ */
  if (step === 'result' && record) {
    const diag = record.tone.diagnostic;
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Calibration · tone + colour</div>
            <h1 className="display">
              Calibration <em>saved.</em>
            </h1>
            <p className="lede">
              {record.displayName} · measured through {hello?.device ?? 'the phone'} · {record.anchorLabel}
            </p>
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Chip tone="info">Tone + colour</Chip>
            {anchor?.source === 'assumed' ? (
              <Chip tone="warn">Assumed sRGB anchor</Chip>
            ) : (
              <Chip tone="muted">{anchor?.nominal ? 'EDID · nominal' : 'Factory ICC anchor'}</Chip>
            )}
            <Chip tone={record.colour?.trusted ? 'ok' : 'warn'}>{record.colour?.trusted ? 'Colour validated' : 'Colour not validated'}</Chip>
          </div>
        </div>

        <div className="stack" style={{ gap: 18 }}>
          {diag && (
            <section className="grid-4">
              <div className="card metric">
                <div className="k">Measured gamma</div>
                <div className="v small">{diag.measuredGamma.toFixed(2)}</div>
                <div className="delta">target {targetCurveLabel(record.tone.target as { curve: 'srgb' | 'gamma' | 'bt1886'; gamma: number })}</div>
              </div>
              <div className="card metric">
                <div className="k">Tone deviation</div>
                <div className="v small">{diag.maxDevPct.toFixed(1)}%</div>
                <div className="delta">largest deviation from the target curve</div>
              </div>
              <div className="card metric">
                <div className="k">White point · measured xy</div>
                <div className="v small">{record.colour ? xyText(record.colour.white.xy) : '—'}</div>
                <div className="delta">{record.colour ? `CCT ${record.colour.white.cct.toFixed(0)} K` : 'not measured'}</div>
              </div>
              <div className="card metric">
                <div className="k">Channel balance · 50%</div>
                <div className="v small">
                  {(diag.channelBalance.rg * 100).toFixed(1)} / {(diag.channelBalance.bg * 100).toFixed(1)}
                </div>
                <div className="delta">R/G · B/G</div>
              </div>
            </section>
          )}

          <CalibrationPanel record={record} notify={notify} />

          <section className="card pad">
            <div className="panel-head">
              <div>
                <h3>Verify the result</h3>
                <p>After you set the profile in Windows, turn it on and run the verification. It measures the display through the applied profile.</p>
              </div>
            </div>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <button className="btn primary" onClick={() => setStep('setup')}>
                <Icon name="shield" /> Verify current profile
              </button>
              <button className="btn subtle" onClick={reset}>
                <Icon name="plus" /> New calibration
              </button>
            </div>
          </section>

          {record.colour && <ColourReportView report={record.colour} />}
          {rampNote && (
            <Note tone="warn" icon="alert">
              {rampNote}
            </Note>
          )}
        </div>
      </div>
    );
  }

  /* ------------------------------------------------------------ */
  /* Verification result                                           */
  /* ------------------------------------------------------------ */
  if (step === 'verify' && verification) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Recalibration check · through the applied profile</div>
            <h1 className="display">
              {verification.pass ? (
                <>
                  Profile <em>checked.</em>
                </>
              ) : (
                <>
                  Check the <em>limits.</em>
                </>
              )}
            </h1>
            <p className="lede">
              {display?.label ?? 'Display'} · target {verification.targetName} · measured through the profile that is active in Windows now
            </p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Chip tone={verification.pass ? 'ok' : 'bad'}>{verification.pass ? 'Checks passed' : 'Check failed'}</Chip>
            <Chip tone="muted">{verification.schema}</Chip>
          </div>
        </div>

        <div className="stack" style={{ gap: 18 }}>
          <section className="grid-4">
            <div className="card metric">
              <div className="k">Measured gamma</div>
              <div className="v small">{verification.measuredGamma.toFixed(2)}</div>
              <div className="delta">
                target {verification.targetGamma.toFixed(2)}
                {verification.gammaChange != null ? ` · change ${verification.gammaChange >= 0 ? '+' : ''}${verification.gammaChange.toFixed(2)} vs before` : ''}
              </div>
            </div>
            <div className="card metric">
              <div className="k">Tone deviation</div>
              <div className="v small">{verification.toneMaxDevPct.toFixed(1)}%</div>
              <div className="delta">largest deviation from the target curve</div>
            </div>
            <div className="card metric">
              <div className="k">White point · measured xy</div>
              <div className="v small">{verification.whiteXy ? xyText(verification.whiteXy) : '—'}</div>
              <div className="delta">
                target {xyText(verification.targetWhiteXy)}
                {verification.whiteDistanceChange != null ? ` · Δ distance ${verification.whiteDistanceChange >= 0 ? '+' : ''}${verification.whiteDistanceChange.toFixed(4)}` : ''}
              </div>
            </div>
            <div className="card metric">
              <div className="k">White vs target · ΔE₀₀</div>
              <div className="v small">{verification.whiteDeltaE != null ? verification.whiteDeltaE.toFixed(2) : '—'}</div>
              <div className="delta">chromaticity only · estimate</div>
            </div>
          </section>

          <section className="card pad">
            <div className="panel-head">
              <div>
                <h3>Verification checks</h3>
                <p>A measurement of the display as it is now, with the profile loaded in Windows.</p>
              </div>
              <Chip tone={verification.pass ? 'ok' : 'bad'}>{verification.pass ? 'All passed' : 'Failed'}</Chip>
            </div>
            <div className="gates">
              {verification.checks.map((c) => (
                <div key={c.id} className="gate">
                  <span className={`gate-icon ${c.pass === null ? 'na' : c.pass ? 'pass' : 'fail'}`}>
                    <Icon name={c.pass === null ? 'eye' : c.pass ? 'check' : 'x'} strokeWidth={2.2} />
                  </span>
                  <div className="gate-main">
                    <div className="gate-label">{c.label}</div>
                    <div className="gate-detail">{c.detail}</div>
                  </div>
                  <div className={`gate-value ${c.pass === false ? 'fail' : 'pass'}`}>{c.value}</div>
                  <div className="gate-limit">{c.limit}</div>
                </div>
              ))}
            </div>
            {verification.baseline ? (
              <div style={{ marginTop: 14 }}>
                <Note icon="info">
                  Compared with the calibration from {fmtDateTime(verification.baseline.createdAt)}: gamma {verification.baseline.gamma.toFixed(2)}
                  {verification.baseline.whiteXy ? ` · white xy ${xyText(verification.baseline.whiteXy)}` : ''}.
                </Note>
              </div>
            ) : (
              <div style={{ marginTop: 14 }}>
                <Note tone="warn" icon="alert">
                  No saved calibration was found for this display, so this check compares with the target only. Run a calibration to keep a baseline for next time.
                </Note>
              </div>
            )}
          </section>

          {colour && <ColourReportView report={colour} />}

          <section className="card pad">
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <button className="btn primary" onClick={reset}>
                <Icon name="plus" /> New calibration
              </button>
              <button className="btn subtle" onClick={() => void start('verify')}>
                <Icon name="refresh" /> Run verification again
              </button>
            </div>
          </section>
        </div>
      </div>
    );
  }

  /* ------------------------------------------------------------ */
  /* Running view                                                  */
  /* ------------------------------------------------------------ */
  if (step === 'run') {
    const fraction = run.total > 0 ? Math.min(1, run.index / run.total) : 0;
    const stage =
      run.phase === 'prepare'
        ? 'Starting the session'
        : run.phase === 'tone'
          ? 'Tone check · measuring the gray and channel ramps'
          : run.phase === 'colour'
            ? 'Colour estimate · measuring colour patches'
            : run.phase === 'solve'
              ? 'Computing the result'
              : 'Closing';
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">{mode === 'verify' ? 'Verification' : 'Calibration'} · measuring</div>
            <h1 className="display">
              Hold <em>still.</em>
            </h1>
            <p className="lede">
              {display?.label ?? 'Display'} → {target?.name ?? 'target'} · {hello?.device ?? 'phone'} over USB · {mode === 'verify' ? 'through the applied profile' : 'tone + colour'}
            </p>
          </div>
          <Chip tone="gold" pulse>
            Running
          </Chip>
        </div>

        <div className="card pad">
          <div className="panel-head" style={{ marginBottom: 10 }}>
            <div>
              <h3>{stage}</h3>
              <p>
                {run.patchLabel || 'Preparing the patch window'}
                {run.total > 0 ? ` · patch ${Math.min(run.index + 1, run.total)} of ${run.total}` : ''} · exposure{' '}
                {run.exposureMs !== undefined ? `${run.exposureMs.toFixed(1)} ms` : '—'}
                {run.message ? ` · ${run.message}` : ''}
              </p>
            </div>
            <span style={MONO}>{Math.round(fraction * 100)}%</span>
          </div>
          <div className="progress">
            <div className="progress-bar" style={{ width: `${fraction * 100}%` }} />
          </div>
          <div className="monitor-body" style={{ marginTop: 18 }}>
            <div className="swatch-wrap">
              <div className="swatch" style={{ background: cssRgb(run.signal[0], run.signal[1], run.signal[2]) }} />
              <div className="swatch-label">
                <span>{run.patchLabel || '—'}</span>
                <span>{run.signal.map((v) => v.toFixed(2)).join(' ')}</span>
              </div>
            </div>
            <div className="readouts">
              <div className="readout big">
                <div className="k">Stage</div>
                <div className="v" style={{ fontSize: 22 }}>
                  {run.phase === 'tone' ? 'Tone' : run.phase === 'colour' ? 'Colour' : run.phase === 'solve' ? 'Solve' : 'Start'}
                </div>
              </div>
              <div className="readout">
                <div className="k">Patch</div>
                <div className="v">
                  {Math.min(run.index, run.total)}
                  <small> / {run.total}</small>
                </div>
              </div>
              <div className="readout">
                <div className="k">Exposure</div>
                <div className="v">
                  {run.exposureMs !== undefined ? run.exposureMs.toFixed(1) : '—'}
                  <small>ms</small>
                </div>
              </div>
            </div>
          </div>
          <div className="divider" />
          <h4 style={{ margin: '0 0 10px', fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--text-3)', fontWeight: 500 }}>
            Session log
          </h4>
          <div style={{ maxHeight: 190, overflow: 'auto', display: 'grid', gap: 4 }}>
            {run.log.slice(-12).map((l, i) => (
              <div key={`${i}-${l.slice(0, 16)}`} style={{ fontSize: 12, color: 'var(--text-2)' }}>
                {l}
              </div>
            ))}
            {run.log.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Waiting for the phone…</div>}
          </div>
          <div className="row" style={{ gap: 12, marginTop: 18, flexWrap: 'wrap' }}>
            <button className="btn subtle" onClick={() => abortRef.current?.abort()}>
              <Icon name="x" /> Cancel session
            </button>
            <span style={{ fontSize: 12, color: 'var(--text-3)', flex: 1, minWidth: 220 }}>
              Do not move the phone, change the room lighting or use the mouse. The patch window fills {display?.label ?? 'the chosen display'} until the session ends.
            </span>
          </div>
          <div style={{ marginTop: 14 }}>
            <Note tone="warn" icon="alert">
              Tone: {LIVE_LIMITS.framesPerPatch} RAW frames per patch. Colour: {COLOUR_PATCHES.length} patches × {PASSES} passes. If a patch clips, the exposure is lowered and the
              patch is read again. The PC stays awake for the whole session. {mode === 'verify' ? 'The display calibration curve is kept active for this check.' : 'The display calibration curve is reset to identity for this session and restored afterwards.'}
            </Note>
          </div>
          {rampNote && (
            <div style={{ marginTop: 12 }}>
              <Note tone="bad" icon="alert">
                {rampNote}
              </Note>
            </div>
          )}
        </div>
      </div>
    );
  }

  /* ------------------------------------------------------------ */
  /* Setup view                                                    */
  /* ------------------------------------------------------------ */
  const stepReason = !display
    ? 'Pick a display to continue.'
    : anchorLoading || !anchor
      ? 'Reading the display anchor…'
      : !connected
        ? 'Connect the phone to continue.'
        : !rawOk
          ? 'This phone has no usable RAW camera.'
          : !placed
            ? 'Confirm the phone placement to continue.'
            : !target
              ? 'Pick an output format to continue.'
              : '';

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Calibration · tone + colour</div>
          <h1 className="display">
            Calibrate the <em>display.</em>
          </h1>
          <p className="lede">
            One session measures the tone curve and the colour of the display, then builds a corrected profile for the output format you choose (for example sRGB gamma 2.2
            or DCI-P3 gamma 2.4). A factory profile is optional.
          </p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Chip tone="info">Tone + colour</Chip>
          <Chip tone="muted">Estimate · not a colorimeter</Chip>
        </div>
      </div>

      {error && (
        <div style={{ marginBottom: 16 }}>
          <Note tone="bad" icon="alert">
            {error}
          </Note>
        </div>
      )}

      <div className="stack setup-stack">
        <section className="card pad">
          <div className="panel-head">
            <div>
              <div className="overline">Step 1</div>
              <h3>Display & anchor</h3>
              <p>Patches fill the chosen display. A factory ICC profile or EDID is used when Windows has one; it is not required.</p>
            </div>
            <Chip tone={anchorLoading ? 'muted' : anchor ? (anchor.source === 'assumed' ? 'warn' : anchor.nominal ? 'warn' : 'ok') : 'bad'}>
              {anchorLoading
                ? 'Reading anchor…'
                : anchor
                  ? anchor.source === 'assumed'
                    ? 'Assumed sRGB · no factory profile'
                    : anchor.nominal
                      ? 'EDID only · nominal'
                      : anchor.source === 'icc+edid'
                        ? 'Factory ICC + EDID'
                        : 'Factory ICC'
                  : 'No anchor'}
            </Chip>
          </div>

          {displays.length === 0 ? (
            <Note tone="warn" icon="alert">
              No display was found. Close the app and open it again.
            </Note>
          ) : (
            <div className="choose-grid">
              {displays.map((d) => (
                <button type="button" key={d.id} className={`choice ${d.id === displayId ? 'selected' : ''}`} onClick={() => setDisplayId(d.id)}>
                  <div className="title">
                    <span>{d.label}</span>
                    <SelectDot on={d.id === displayId} />
                  </div>
                  <div className="desc">
                    {d.width} × {d.height} px · {d.refreshRate || '—'} Hz · {d.colorDepth || '—'}-bit
                  </div>
                  <div className="tags">
                    <Chip tone={d.id === displayId ? 'gold' : 'muted'}>{d.primary ? 'Primary' : 'Secondary'}</Chip>
                    <Chip tone="muted">Scale {Math.round(d.scaleFactor * 100)}%</Chip>
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="divider" />

          <div className="subhead">
            <h4>Display anchor</h4>
            <button type="button" className="btn ghost sm" onClick={() => void loadAnchor()} disabled={anchorLoading}>
              <Icon name="refresh" /> Re-read anchor
            </button>
          </div>

          {anchorLoading && (
            <div className="row" style={{ gap: 10, color: 'var(--text-3)', fontSize: 13 }}>
              <Spinner /> Reading EDID and factory ICC profiles…
            </div>
          )}

          {!anchorLoading && anchor && (
            <>
              <div className="anchor-summary">
                <span className="anchor-source">{anchor.sourceLabel}</span>
                {anchor.source !== 'assumed' && anchor.whiteLuminanceNits != null && (
                  <span className="anchor-count">white luminance {anchor.whiteLuminanceNits.toFixed(1)} cd/m² (profile tag)</span>
                )}
              </div>
              {anchorInfo && (
                <div style={{ marginTop: 12 }}>
                  <Note tone="warn" icon="alert">
                    {anchorInfo} The calibration still runs. The tone curves are measured directly; the colour estimate uses the assumed primaries and white point.
                  </Note>
                </div>
              )}
              {anchor.warnings.length > 0 && anchor.source !== 'assumed' && (
                <div className="warn-list" style={{ marginTop: 12 }}>
                  {anchor.warnings.map((w, i) => (
                    <Note key={i} tone="warn" icon="alert">
                      {w}
                    </Note>
                  ))}
                </div>
              )}
            </>
          )}
        </section>

        <section className="card pad">
          <div className="panel-head">
            <div>
              <div className="overline">Step 2</div>
              <h3>Phone link</h3>
              <p>The phone captures RAW frames over USB. This PC fits the tone and colour models.</p>
            </div>
            <Chip tone={connected ? 'ok' : 'muted'} pulse={connected}>
              {linkBusy === 'usb' ? 'Setting up USB…' : linkBusy === 'connect' ? 'Connecting…' : connected ? 'Connected' : 'Not connected'}
            </Chip>
          </div>

          {connected && hello ? (
            <>
              <div className="connected-summary">
                <div className="connected-device">
                  <span className="connected-icon">
                    <Icon name="phone" />
                  </span>
                  <div>
                    <b>{hello.device}</b>
                    <span>
                      Camera {caps.cameraId ?? '—'} · {caps.hardwareLevel ?? 'UNKNOWN'} · RAW {caps.cfa ?? '?'} · {caps.lens ?? '—'}
                    </span>
                  </div>
                </div>
                <div className="pill-row">
                  <Chip tone={rawOk ? 'ok' : 'bad'}>{rawOk ? 'RAW + manual control' : 'RAW or manual missing'}</Chip>
                  <Chip tone="muted">Android SDK {hello.sdk}</Chip>
                  <Chip tone="muted">Bridge v{hello.bridgeVersion ?? '—'}</Chip>
                </div>
              </div>
              {!rawOk && (
                <div style={{ marginTop: 12 }}>
                  <Note tone="bad" icon="alert">
                    This phone camera does not offer RAW_SENSOR and MANUAL_SENSOR. It cannot take readings. Use another phone.
                  </Note>
                </div>
              )}
            </>
          ) : (
            <>
              <ol className="inline-steps">
                <li>Connect the phone with a USB cable, unlock it and open the Vincent app.</li>
                <li>Allow USB debugging for this computer and choose File transfer.</li>
                <li>Press Set up USB link below. The status should turn Connected.</li>
              </ol>
              <details className="disclosure-inline">
                <summary>First time? Enable USB debugging</summary>
                <ol>
                  <li>
                    On the phone: Settings → About phone → tap <b>Build number</b> 7 times.
                  </li>
                  <li>Turn on USB debugging in Settings → System → Developer options.</li>
                  <li>Allow this computer's debugging prompt and tick “Always allow”.</li>
                  <li>Install the Vincent Display APK, open it and allow the camera.</li>
                </ol>
              </details>
            </>
          )}

          {linkError && (
            <div style={{ marginTop: 14 }}>
              <Note tone="bad" icon="alert">
                {linkError}
              </Note>
            </div>
          )}

          <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
            <button type="button" className="btn primary" onClick={() => void setupLink()} disabled={linkBusy !== null}>
              {linkBusy ? <Spinner /> : <Icon name="phone" />}
              {linkBusy === 'usb' ? 'Setting up USB…' : linkBusy === 'connect' ? 'Connecting…' : connected ? 'Set up USB link again' : 'Set up USB link'}
            </button>
            {!connected && (
              <button type="button" className="btn subtle" onClick={() => void connectOnly()} disabled={linkBusy !== null}>
                <Icon name="refresh" /> Connect phone
              </button>
            )}
            {connected && (
              <button type="button" className="btn subtle" onClick={() => void disconnect()} disabled={linkBusy !== null}>
                Disconnect
              </button>
            )}
            <button type="button" className="btn ghost sm" onClick={() => void loadDisplays()}>
              <Icon name="refresh" /> Refresh displays
            </button>
          </div>
        </section>

        <section className="card pad">
          <PlacementGuide confirmed={placed} onConfirm={() => setPlaced(true)} onReset={() => setPlaced(false)} />
        </section>

        <section className="card pad">
          <div className="panel-head">
            <div>
              <div className="overline">Step 3</div>
              <h3>Output format and mode</h3>
              <p>The calibration is measured once. The output format can be changed at any time after the measurement, without measuring again.</p>
            </div>
          </div>
          <div className="choose-grid">
            {TARGET_CHOICES.map((t) => {
              const selected = t.id === targetId;
              return (
                <button type="button" key={t.id} className={`choice ${selected ? 'selected' : ''}`} onClick={() => setTargetId(t.id)}>
                  <div className="title">
                    <span>{t.name}</span>
                    <SelectDot on={selected} />
                  </div>
                  <div className="desc">{t.curve}</div>
                  <div className="desc" style={{ color: 'var(--text-3)' }}>
                    {t.description}
                  </div>
                </button>
              );
            })}
          </div>
          <div className="divider" />
          <div className="choose-grid">
            <button type="button" className={`choice ${mode === 'calibrate' ? 'selected' : ''}`} onClick={() => setMode('calibrate')}>
              <div className="title">
                <span>New calibration</span>
                <SelectDot on={mode === 'calibrate'} />
              </div>
              <div className="desc">Measure the native display and build a corrected profile. The Windows calibration curve is reset to identity for the measurement and restored afterwards.</div>
            </button>
            <button
              type="button"
              className={`choice ${mode === 'verify' ? 'selected' : ''}`}
              onClick={() => {
                setMode('verify');
                if (baseline) setTargetId(baseline.targetId);
              }}
            >
              <div className="title">
                <span>Verify current profile</span>
                <SelectDot on={mode === 'verify'} />
              </div>
              <div className="desc">Keep the profile that is active in Windows and measure the display through it. The result shows how close the gamma, tone and white point are to the target.</div>
            </button>
          </div>
          {mode === 'verify' && (
            <div style={{ marginTop: 14 }}>
              {baseline ? (
                <Note icon="info">
                  Baseline calibration: {fmtDateTime(baseline.createdAt)} · target {TARGETS.find((t) => t.id === baseline.targetId)?.name ?? baseline.targetId}. Turn on the profile
                  in Windows Color Management (or press Set in Windows Color Management in the calibration result) before you verify.
                </Note>
              ) : (
                <Note tone="warn" icon="alert">
                  No saved calibration was found for this display. The check still runs against the target, without a before/after comparison. Make sure the profile is on in
                  Windows Color Management.
                </Note>
              )}
            </div>
          )}
        </section>

        {savedRecord && mode === 'calibrate' && (
          <section className="card pad">
            <div className="panel-head">
              <div>
                <h3>Last calibration</h3>
                <p>{savedRecord.displayName} · {fmtDateTime(savedRecord.createdAt)}</p>
              </div>
              <button type="button" className="btn subtle sm" onClick={() => setRecord(savedRecord)}>
                <Icon name="arrowRight" /> Open result
              </button>
            </div>
            <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
              Re-export it as {calibratedBaseName({ displayName: savedRecord.displayName, outputTargetName: 'another format' })} or change the output format without measuring again.
            </span>
          </section>
        )}

        <section className="card pad">
          <div className="panel-head">
            <div>
              <h3>What this measures</h3>
              <p>
                Tone: {LIVE_LIMITS.framesPerPatch + 0} groups of gray and red / green / blue ramps. Colour: {COLOUR_PATCHES.length} patches × {PASSES} passes for white point,
                primaries and gamut coverage. The profile corrects the tone curve and the white-point balance.
              </p>
            </div>
            <Chip tone="info">Estimate</Chip>
          </div>
          <Note tone="warn" icon="alert">
            <b>Estimate, not a colorimeter measurement.</b> The camera is not a reference instrument. A factory profile makes the colour estimate better; without one, the
            primaries and white point are assumed. Validated means the internal checks passed; it does not mean certified.
          </Note>
        </section>

        <section className="card action-bar">
          {!canStart && <span className="action-hint">{stepReason}</span>}
          <button type="button" className="btn primary lg" onClick={() => void start(mode)} disabled={!canStart}>
            <Icon name="play" /> {mode === 'verify' ? 'Start verification' : 'Start calibration'}
          </button>
        </section>
      </div>
    </div>
  );
}
