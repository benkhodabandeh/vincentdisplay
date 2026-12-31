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
  type WifiSetupResult,
} from '../core/live';
import {
  buildCalibrationRecord,
  buildVerificationReport,
  calibrationTargetChoices,
  xyText,
  type CalibrationRecord,
  type VerificationReport,
} from '../core/calibration';
import { TARGETS } from '../core/session';
import { Chip, Note, SelectDot, Spinner } from './common';
import { CalibrationPanel } from './CalibrationPanel';
import { ColourReportView } from './ColourReportView';
import { Icon, type IconName } from './icons';
import { PlacementGuide } from './PlacementGuide';
import { latestCalibrationFor, type Prefs } from './store';
import { DismissibleTip } from './Tips';
import { cssRgb, fmtDateTime, sleep } from './util';

type Step = 'setup' | 'run' | 'result' | 'verify';
type Mode = 'calibrate' | 'verify';
type SetupStep = 'display' | 'phone' | 'place' | 'output';

const SETUP_STEPS: Array<{ id: SetupStep; label: string }> = [
  { id: 'display', label: 'Display' },
  { id: 'phone', label: 'Phone' },
  { id: 'place', label: 'Place' },
  { id: 'output', label: 'Output' },
];

const SETUP_TIPS: Record<SetupStep, { icon: IconName; title: string; body: string }> = {
  display: {
    icon: 'monitor',
    title: 'Not sure which screen?',
    body: 'Pick the display you are looking at. Patches open full screen on that display only.',
  },
  phone: {
    icon: 'phone',
    title: 'Phone not showing up?',
    body: 'Both devices need the same Wi-Fi network name — guest Wi-Fi often blocks them. Turn off VPNs, or type the phone address shown in the Vincent app.',
  },
  place: {
    icon: 'sun',
    title: 'Avoid glare',
    body: 'Dim room lights and keep reflections off the screen while the patches run. Rest the phone on something steady.',
  },
  output: {
    icon: 'sparkle',
    title: 'You can change this later',
    body: 'The measurement is saved. Pick any output format now and switch to another one from the result without measuring again.',
  },
};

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
  prefs,
  onPrefs,
  notify,
}: {
  calibrations: CalibrationRecord[];
  onCalibration: (record: CalibrationRecord) => void;
  presetDisplayId?: number | null;
  onPresetUsed?: () => void;
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  notify: (msg: string, tone?: 'ok' | 'bad' | 'info') => void;
}) {
  const [step, setStep] = useState<Step>('setup');
  const [setupStep, setSetupStep] = useState<SetupStep>('display');
  const [displays, setDisplays] = useState<LiveDisplay[]>([]);
  const [displayId, setDisplayId] = useState<number | null>(null);
  const [link, setLink] = useState<LinkStatus | null>(null);
  const [linkBusy, setLinkBusy] = useState<'find' | 'connect' | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [manualHost, setManualHost] = useState('');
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
    setSetupStep('display');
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
  const phoneReady = connected && rawOk;
  const ready = Boolean(display && anchor && phoneReady);
  const canStart = ready && placed && Boolean(target);
  const baseline = display ? latestCalibrationFor(calibrations, String(display.id), display.label) : null;
  const canVerify = ready && placed && Boolean(target);
  const verifyHint = !display
    ? 'Pick a display in setup first.'
    : anchorLoading || !anchor
      ? 'The display anchor is still loading.'
      : !connected
        ? 'Reconnect the phone in setup, then run verification.'
        : !rawOk
          ? 'This phone camera cannot take readings.'
          : !placed
            ? 'Confirm the phone is in place in setup first.'
            : '';

  const setupLink = async () => {
    const api = window.vincent;
    if (!api || linkBusy) return;
    setLinkBusy('find');
    setLinkError(null);
    const found: WifiSetupResult = await api.wifiSetup();
    setLinkBusy(null);
    await refreshLink();
    if (!found.ok) {
      setLinkError(found.error || 'No phone was found on your network.');
      notify('No phone found.', 'bad');
      return;
    }
    notify(`Phone connected: ${found.hello?.device ?? 'phone'}`, 'ok');
  };

  const connectOnly = async (host?: string) => {
    const api = window.vincent;
    if (!api || linkBusy) return;
    setLinkBusy('connect');
    setLinkError(null);
    const res = await api.linkConnect(host?.trim() || undefined);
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
          if (!res.ok || !res.hello) throw new Error(res.error || 'The phone did not answer. Check the Wi-Fi or hotspot connection and try again.');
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
    setMode('calibrate');
    setSetupStep('display');
    setStep('setup');
    void refreshLink();
  };

  const openSetupStep = (id: SetupStep) => {
    setSetupStep(id);
    document.getElementById('vd-content')?.scrollTo({ top: 0 });
  };

  const openVerifySetup = () => {
    setMode('verify');
    if (baseline) setTargetId(baseline.targetId);
    openSetupStep(!display ? 'display' : !phoneReady ? 'phone' : !placed ? 'place' : 'output');
    setStep('setup');
  };

  const verifyNow = () => {
    if (!canVerify) {
      openVerifySetup();
      return;
    }
    setMode('verify');
    if (baseline) setTargetId(baseline.targetId);
    void start('verify');
  };

  const openSavedRecord = (rec: CalibrationRecord) => {
    setRecord(rec);
    setStep('result');
  };

  /* ------------------------------------------------------------ */
  /* Calibration result                                            */
  /* ------------------------------------------------------------ */
  if (step === 'result' && record) {
    const anchorChip =
      anchor?.source === 'assumed'
        ? { label: 'Assumed sRGB anchor', tone: 'warn' as const }
        : anchor?.nominal
          ? { label: 'EDID · nominal', tone: 'warn' as const }
          : { label: 'Factory ICC anchor', tone: 'muted' as const };
    return (
      <CalibrationPanel
        record={record}
        phoneName={hello?.device ?? 'the phone'}
        anchorChip={anchorChip}
        prefs={prefs}
        onPrefs={onPrefs}
        notify={notify}
        canVerify={canVerify}
        verifyHint={verifyHint}
        onVerifyNow={verifyNow}
        onOpenSetup={openVerifySetup}
        onNewCalibration={reset}
        rampNote={rampNote}
      />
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

          {colour && (
            <details className="disclosure card result-details">
              <summary>
                <span>Full colour estimate (advanced)</span>
                <span className="disclosure-hint">Level B · camera + factory profile</span>
              </summary>
              <div className="result-details-body">
                <ColourReportView report={colour} />
              </div>
            </details>
          )}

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
              {display?.label ?? 'Display'} → {target?.name ?? 'target'} · {hello?.device ?? 'phone'} over Wi-Fi{link?.host ? ` (${link.host})` : ''} · {mode === 'verify' ? 'through the applied profile' : 'tone + colour'}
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
  /* Setup wizard                                                  */
  /* ------------------------------------------------------------ */
  const setupIdx = SETUP_STEPS.findIndex((s) => s.id === setupStep);
  const setupUnlocked = (id: SetupStep) => {
    if (id === 'display') return true;
    if (id === 'phone') return Boolean(display);
    if (id === 'place') return Boolean(display) && phoneReady;
    return Boolean(display) && phoneReady && placed;
  };
  const canAdvance =
    setupStep === 'display' ? Boolean(display) : setupStep === 'phone' ? phoneReady : setupStep === 'place' ? placed : false;
  const setupHint =
    setupStep === 'display'
      ? !display
        ? 'Pick a display to continue.'
        : ''
      : setupStep === 'phone'
        ? !connected
          ? 'Connect the phone to continue.'
          : !rawOk
            ? 'This phone has no usable RAW camera.'
            : ''
        : setupStep === 'place'
          ? !placed
            ? 'Confirm the phone placement to continue.'
            : ''
          : !display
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

  const anchorStatusChip = anchorLoading ? (
    <Chip tone="muted">Reading anchor…</Chip>
  ) : anchor ? (
    <Chip tone={anchor.source === 'assumed' ? 'warn' : anchor.nominal ? 'warn' : 'ok'}>
      {anchor.source === 'assumed'
        ? 'Assumed sRGB · no factory profile'
        : anchor.nominal
          ? 'EDID only · nominal'
          : anchor.source === 'icc+edid'
            ? 'Factory ICC + EDID'
            : 'Factory ICC'}
    </Chip>
  ) : (
    <Chip tone="bad">No anchor</Chip>
  );

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Calibration · setup</div>
          <h1 className="display">
            Set up the <em>calibration.</em>
          </h1>
          <p className="lede">Four quick checks, then the phone measures your screen and builds a corrected profile.</p>
        </div>
        <div className="steps" role="tablist" aria-label="Setup steps">
          {SETUP_STEPS.map((s, i) => {
            const unlocked = setupUnlocked(s.id);
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={setupStep === s.id}
                disabled={!unlocked}
                className={`step-pill ${i === setupIdx ? 'active' : i < setupIdx ? 'done' : ''}`}
                onClick={() => unlocked && openSetupStep(s.id)}
              >
                <span className="n">{i < setupIdx ? <Icon name="check" width={10} height={10} strokeWidth={2.6} /> : i + 1}</span>
                {s.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="wizard-grid">
        <div className="wizard-main">
          {error && (
            <Note tone="bad" icon="alert">
              {error}
            </Note>
          )}

          {setupStep === 'display' && (
            <section className="card pad">
              <div className="panel-head">
                <div>
                  <div className="overline">Step 1 of 4</div>
                  <h3>Which screen are you tuning?</h3>
                  <p>Patches fill only this display while it is measured.</p>
                </div>
                {anchorStatusChip}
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
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn ghost sm" onClick={() => void loadDisplays()}>
                    <Icon name="refresh" /> Refresh displays
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => void loadAnchor()} disabled={anchorLoading}>
                    <Icon name="refresh" /> Re-read anchor
                  </button>
                </div>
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
          )}

          {setupStep === 'phone' && (
            <section className="card pad">
              <div className="panel-head">
                <div>
                  <div className="overline">Step 2 of 4</div>
                  <h3>Connect your phone</h3>
                  <p>Use your phone as the measuring camera over Wi-Fi or a mobile hotspot. No cable and no phone settings needed.</p>
                </div>
                <Chip tone={connected ? 'ok' : 'muted'} pulse={linkBusy !== null || connected}>
                  {linkBusy === 'find' ? 'Searching…' : linkBusy === 'connect' ? 'Connecting…' : connected ? 'Connected' : 'Not connected'}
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
                      {link?.host && <Chip tone="muted">Wi-Fi · {link.host}</Chip>}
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
                    <li>Put the phone and this PC on the same Wi-Fi — or join the phone’s mobile hotspot from this PC.</li>
                    <li>Open the Vincent app on the phone on the Meter tab and allow camera access.</li>
                    <li>
                      Press <b>Find my phone</b> below. The status should turn Connected.
                    </li>
                  </ol>
                  <details className="disclosure-inline">
                    <summary>Phone not found? Try these first</summary>
                    <ol>
                      <li>Wait a few seconds and press <b>Find my phone</b> again.</li>
                      <li>Make sure the phone is on Wi-Fi (not mobile data only) and both devices show the same network name. Guest Wi-Fi often blocks devices from seeing each other.</li>
                      <li>Turn off any VPN on the PC or phone for the session.</li>
                      <li>No Wi-Fi network? Turn on the phone’s mobile hotspot, connect this PC to it, then press <b>Find my phone</b>.</li>
                      <li>
                        You can also type the address shown in the Vincent app on the phone below (for example <span className="mono">192.168.1.23</span>).
                      </li>
                    </ol>
                  </details>
                  <div className="link-manual">
                    <label htmlFor="cal-phone-address">Phone address (only if automatic search fails)</label>
                    <div className="row" style={{ gap: 8, marginTop: 6 }}>
                      <input
                        id="cal-phone-address"
                        className="text-input"
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="e.g. 192.168.1.23"
                        value={manualHost}
                        onChange={(e) => setManualHost(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void connectOnly(manualHost);
                          }
                        }}
                      />
                      <button type="button" className="btn subtle" onClick={() => void connectOnly(manualHost)} disabled={linkBusy !== null || !manualHost.trim()}>
                        Connect
                      </button>
                    </div>
                  </div>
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
                  {linkBusy === 'find' ? 'Searching for your phone…' : linkBusy === 'connect' ? 'Connecting…' : connected ? 'Find my phone again' : 'Find my phone'}
                </button>
                {!connected && link?.host && (
                  <button type="button" className="btn subtle" onClick={() => void connectOnly()} disabled={linkBusy !== null}>
                    <Icon name="refresh" /> Reconnect to {link.host}
                  </button>
                )}
                {connected && (
                  <button type="button" className="btn subtle" onClick={() => void disconnect()} disabled={linkBusy !== null}>
                    Disconnect
                  </button>
                )}
              </div>
            </section>
          )}

          {setupStep === 'place' && (
            <section className="card pad">
              <PlacementGuide eyebrow="Step 3 of 4" confirmed={placed} onConfirm={() => setPlaced(true)} onReset={() => setPlaced(false)} />
            </section>
          )}

          {setupStep === 'output' && (
            <section className="card pad">
              <div className="panel-head">
                <div>
                  <div className="overline">Step 4 of 4</div>
                  <h3>Choose the output format</h3>
                  <p>Pick what the screen should match. You can change it later without measuring again.</p>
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
              <div className="subhead">
                <h4>What should this session do?</h4>
              </div>
              <div className="choose-grid">
                <button type="button" className={`choice ${mode === 'calibrate' ? 'selected' : ''}`} onClick={() => setMode('calibrate')}>
                  <div className="title">
                    <span>New calibration</span>
                    <SelectDot on={mode === 'calibrate'} />
                  </div>
                  <div className="desc">Measure the screen as it is now and build a corrected profile. The Windows calibration curve is reset during the measurement and restored afterwards.</div>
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
                  <div className="desc">Keep the profile that is active in Windows and measure through it. The result shows how close gamma, tone and white point are to the target.</div>
                </button>
              </div>
              {mode === 'verify' && (
                <div style={{ marginTop: 14 }}>
                  {baseline ? (
                    <Note icon="info">
                      Compares with your calibration from {fmtDateTime(baseline.createdAt)} (target {TARGETS.find((t) => t.id === baseline.targetId)?.name ?? baseline.targetId}). Turn on
                      the profile in Windows first, then verify.
                    </Note>
                  ) : (
                    <Note tone="warn" icon="alert">
                      No saved calibration was found for this display. The check still runs against the target, without a before/after comparison. Make sure the profile is
                      on in Windows Color Management.
                    </Note>
                  )}
                </div>
              )}
              <details className="disclosure-inline">
                <summary>What will be measured?</summary>
                <p>
                  Tone: {LIVE_LIMITS.framesPerPatch + 0} groups of gray and red / green / blue ramps. Colour: {COLOUR_PATCHES.length} patches × {PASSES} passes for white point,
                  primaries and gamut coverage. The profile corrects the tone curve and the white-point balance.
                </p>
                <div style={{ marginTop: 10 }}>
                  <Note tone="warn" icon="alert">
                    <b>Estimate, not a colorimeter measurement.</b> The camera is not a reference instrument. A factory profile makes the colour estimate better; without
                    one, the primaries and white point are assumed. Validated means the internal checks passed; it does not mean certified.
                  </Note>
                </div>
              </details>
            </section>
          )}
        </div>

        <aside className="wizard-side">
          <div className="card summary">
            <h4>Session summary</h4>
            <div className="summary-row">
              <span className="k">Display</span>
              <span className="v">
                {display?.label ?? 'Not chosen'}
                {display && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-3)', fontWeight: 400 }}>
                    {display.width} × {display.height} px
                  </div>
                )}
              </span>
            </div>
            <div className="summary-row">
              <span className="k">Phone</span>
              <span className="v">
                {connected && hello ? hello.device : 'Not connected'}
                <div style={{ fontSize: 11.5, color: 'var(--text-3)', fontWeight: 400 }}>{connected ? (rawOk ? 'RAW + manual control' : 'RAW missing') : 'Step 2'}</div>
              </span>
            </div>
            <div className="summary-row">
              <span className="k">Placement</span>
              <span className="v">{placed ? 'In place' : 'Not confirmed'}</span>
            </div>
            <div className="summary-row">
              <span className="k">Output format</span>
              <span className="v">
                {target?.name ?? 'Not chosen'}
                {target && <div style={{ fontSize: 11.5, color: 'var(--text-3)', fontWeight: 400 }}>{target.curve}</div>}
              </span>
            </div>
            <div className="summary-row">
              <span className="k">Mode</span>
              <span className="v">{mode === 'verify' ? 'Verify current profile' : 'New calibration'}</span>
            </div>
            {savedRecord && mode === 'calibrate' && (
              <button type="button" className="btn ghost sm summary-link" onClick={() => openSavedRecord(savedRecord)}>
                Open last result <Icon name="arrowRight" />
              </button>
            )}
          </div>

          <DismissibleTip
            id={`setup-${setupStep}`}
            prefs={prefs}
            onPrefs={onPrefs}
            icon={SETUP_TIPS[setupStep].icon}
            title={SETUP_TIPS[setupStep].title}
          >
            {SETUP_TIPS[setupStep].body}
          </DismissibleTip>

          <div className="card pad wizard-nav">
            {setupHint && <div className="wizard-hint">{setupHint}</div>}
            {setupStep !== 'output' ? (
              <>
                <button
                  type="button"
                  className="btn primary lg"
                  onClick={() => openSetupStep(SETUP_STEPS[setupIdx + 1].id)}
                  disabled={!canAdvance}
                >
                  Next <Icon name="arrowRight" />
                </button>
                {setupIdx > 0 && (
                  <button type="button" className="btn subtle" style={{ width: '100%' }} onClick={() => openSetupStep(SETUP_STEPS[setupIdx - 1].id)}>
                    <Icon name="arrowLeft" /> Back
                  </button>
                )}
              </>
            ) : (
              <>
                <button type="button" className="btn primary lg" onClick={() => void start(mode)} disabled={!canStart}>
                  <Icon name="play" /> {mode === 'verify' ? 'Start verification' : 'Start calibration'}
                </button>
                <button type="button" className="btn subtle" style={{ width: '100%' }} onClick={() => openSetupStep('place')}>
                  <Icon name="arrowLeft" /> Back
                </button>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
