import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LIVE_CHANNEL_LEVELS,
  LIVE_GRAY_VALUES,
  LIVE_LIMITS,
  buildLivePattern,
  runLiveSession,
  type LinkStatus,
  type LiveDisplay,
  type LiveHello,
  type LiveProgress,
  type LiveReading,
  type LiveTransport,
  type UsbSetupResult,
} from '../core/live';
import { TARGETS, type SessionResult } from '../core/session';
import { Chip, Note, SelectDot, Spinner } from './common';
import { Icon } from './icons';
import { PlacementGuide } from './PlacementGuide';
import { ResultsView } from './results';
import { cssRgb, sleep } from './util';

type Step = 'setup' | 'target' | 'run' | 'result';

const STEPS = ['Display & phone', 'Target', 'Session'];
const STEP_INDEX: Record<Step, number> = { setup: 0, target: 1, run: 2, result: 2 };

const MONO: React.CSSProperties = { fontFamily: 'JetBrains Mono Variable, monospace', fontSize: 12, color: 'var(--text-3)' };

function curveName(t: { curve: string; gamma: number }): string {
  switch (t.curve) {
    case 'srgb':
      return 'sRGB piecewise';
    case 'gamma':
      return `gamma ${t.gamma}`;
    case 'bt1886':
      return 'BT.1886';
    default:
      return t.curve;
  }
}

interface RunState {
  phase: string;
  index: number;
  total: number;
  patchLabel: string;
  signal: [number, number, number];
  exposureMs?: number;
  reading?: LiveReading;
  message?: string;
  log: string[];
}

const BLANK_RUN: RunState = { phase: 'prepare', index: 0, total: 0, patchLabel: '', signal: [0, 0, 0], log: [] };

export function LiveCalibrate({
  presetDisplayId,
  onPresetUsed,
  onReport,
  notify,
}: {
  presetDisplayId?: number | null;
  onPresetUsed?: () => void;
  onReport: (r: SessionResult) => void;
  notify: (msg: string, tone?: 'ok' | 'bad') => void;
}) {
  const [step, setStep] = useState<Step>('setup');
  const [displays, setDisplays] = useState<LiveDisplay[]>([]);
  const [displayId, setDisplayId] = useState<number | null>(null);
  const [targetId, setTargetId] = useState('srgb');
  const [link, setLink] = useState<LinkStatus | null>(null);
  const [linkBusy, setLinkBusy] = useState<'usb' | 'connect' | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rampNote, setRampNote] = useState<string | null>(null);
  const [run, setRun] = useState<RunState>(BLANK_RUN);
  const [result, setResult] = useState<SessionResult | null>(null);
  const [placed, setPlaced] = useState(false);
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
      // The shell stays usable even if the status call fails.
    }
  }, []);

  useEffect(() => {
    void loadDisplays();
    void refreshLink();
  }, [loadDisplays, refreshLink]);

  // Keep the phone card and the Continue / Start buttons in step with the real link state.
  useEffect(() => {
    const t = window.setInterval(() => {
      if (linkBusy === null) void refreshLink();
    }, 2000);
    return () => window.clearInterval(t);
  }, [refreshLink, linkBusy]);

  useEffect(() => {
    if (presetDisplayId == null) return;
    setDisplayId(presetDisplayId);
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
  const ready = Boolean(display && connected && rawOk);
  const canContinue = ready && placed;
  const patternCount = buildLivePattern().length;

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

  const start = async () => {
    const api = window.vincent;
    const d = displays.find((x) => x.id === displayId);
    const t = TARGETS.find((x) => x.id === targetId);
    if (!api || !d || !t) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setError(null);
    setRampNote(null);
    setResult(null);
    setRun(BLANK_RUN);
    setStep('run');
    try {
      const opened = await api.patchOpen(d.id);
      if (!opened.ok) throw new Error(opened.error || 'The patch window could not open on the selected display.');
      if (opened.ramp && (!opened.ramp.identity || opened.ramp.error)) {
        setRampNote(
          `Windows gamma ramp check: ${opened.ramp.error || 'the identity gamma ramp was not confirmed by read-back'}. The display calibration curve may still be active during this session, so the measured tone curve can include it.`,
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
      const res = await runLiveSession({
        transport,
        display: d,
        targetId: t.id,
        showPatch: async (signal) => {
          await api.patchSet({ r: signal[0], g: signal[1], b: signal[2] });
        },
        onProgress: (p: LiveProgress) => {
          if (ctrl.signal.aborted) return;
          setRun((cur) => ({
            phase: p.phase,
            index: p.index,
            total: p.total || cur.total,
            patchLabel: p.patch.label,
            signal: [p.patch.r, p.patch.g, p.patch.b],
            exposureMs: p.exposureMs ?? cur.exposureMs,
            reading: p.phase === 'measure' && p.message === 'Measured' ? p.reading : cur.reading,
            message: p.message,
            log: cur.log,
          }));
        },
        log: (line) => {
          if (ctrl.signal.aborted) return;
          setRun((cur) => ({ ...cur, log: [...cur.log.slice(-60), line] }));
        },
        signal: ctrl.signal,
      });
      setResult(res);
      onReport(res);
      setStep('result');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const cancelled = ctrl.signal.aborted || /cancelled/i.test(msg);
      setError(cancelled ? 'Session cancelled. No report was saved.' : msg);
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
    setResult(null);
    setError(null);
    setRampNote(null);
    setRun(BLANK_RUN);
    setStep('setup');
    void refreshLink();
  };

  /* ------------------------------------------------------------ */
  /* Result view                                                   */
  /* ------------------------------------------------------------ */
  if (step === 'result' && result) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Tone check · Level C diagnostic</div>
            <h1 className="display">
              Diagnostic <em>reading.</em>
            </h1>
          </div>
          <div className="steps">
            {STEPS.map((s, i) => (
              <span key={s} className={`step-pill ${i === 2 ? 'active done' : 'done'}`}>
                <span className="n">
                  <Icon name="check" width={10} height={10} strokeWidth={2.6} />
                </span>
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
    const fraction = run.total > 0 ? Math.min(1, run.index / run.total) : 0;
    const heading =
      run.phase === 'prepare' ? 'Starting the session' : run.phase === 'solve' ? 'Computing the diagnostic' : run.phase === 'done' ? 'Closing' : 'Measuring the patches';
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Tone check · measuring</div>
            <h1 className="display">
              Hold <em>still.</em>
            </h1>
            <p className="lede">
              {display?.name ?? 'Display'} → {target?.name ?? 'target'} · {hello?.device ?? 'phone'} over USB · Level C diagnostic
            </p>
          </div>
          <Chip tone="gold" pulse>
            Running
          </Chip>
        </div>

        <div className="card pad">
          <div className="panel-head" style={{ marginBottom: 10 }}>
            <div>
              <h3>{heading}</h3>
              <p>
                {run.patchLabel || 'Preparing the patch window'}
                {run.total > 0 ? ` · patch ${Math.min(run.index + 1, run.total)} of ${run.total}` : ''} · exposure{' '}
                {run.exposureMs !== undefined ? `${run.exposureMs} ms` : '—'}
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
                <div className="k">RAW signal · peak channel</div>
                <div className="v">{run.reading ? Math.max(...run.reading.mean).toFixed(3) : '—'}</div>
              </div>
              <div className="readout">
                <div className="k">Noise σ</div>
                <div className="v">
                  {run.reading ? run.reading.stdErrorPct.toFixed(2) : '—'}
                  <small>%</small>
                </div>
              </div>
              <div className="readout">
                <div className="k">Frames · exposure</div>
                <div className="v">
                  {run.reading ? `${run.reading.frames} · ${run.reading.exposureMs.toFixed(1)}` : '—'}
                  <small>{run.reading ? 'ms' : ''}</small>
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
              Do not move the phone or use the mouse. The patch window fills {display?.name ?? 'the chosen display'} until the session ends.
            </span>
          </div>
          <Note tone="warn" icon="alert">
            A session can take one to two minutes: each patch is shown for 0.3 s, then the phone reads {LIVE_LIMITS.framesPerPatch} RAW frames. If a patch clips, the
            exposure is lowered and the patch is measured again. White must not clip or sit at the camera floor; if it does, the session stops without saving a report.
          </Note>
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
  /* Wizard steps                                                  */
  /* ------------------------------------------------------------ */
  const idx = STEP_INDEX[step];

  const stepReason = !display
    ? 'Pick a display to continue.'
    : !connected
      ? 'Connect the phone to continue.'
      : !rawOk
        ? 'This phone has no usable RAW camera.'
        : 'Confirm the phone placement to continue.';

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Tone check · Level C diagnostic</div>
          <h1 className="display">
            Tone <em>check.</em>
          </h1>
          <p className="lede">
            Measure the display’s relative tone curve with the phone’s RAW camera. Level C reports tone only — no ΔE, nits, white point or gamut claims.
          </p>
        </div>
        <div className="steps" aria-label="Session setup steps">
          {STEPS.map((s, i) => (
            <span key={s} className={`step-pill ${i === idx ? 'active' : i < idx ? 'done' : ''}`} aria-current={i === idx ? 'step' : undefined}>
              <span className="n">{i < idx ? <Icon name="check" width={10} height={10} strokeWidth={2.6} /> : i + 1}</span>
              {s}
            </span>
          ))}
        </div>
      </div>

      {error && (
        <div style={{ marginBottom: 16 }}>
          <Note tone="bad" icon="alert">
            {error}
          </Note>
        </div>
      )}

      {step === 'setup' && (
        <div className="stack setup-stack">
          <section className="card pad">
            <div className="panel-head">
              <div>
                <div className="overline">Step 1</div>
                <h3>Display under test</h3>
                <p>Patches take over this display in a full-screen window while the session runs.</p>
              </div>
              <Chip tone="violet">Level C · SDR</Chip>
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
          </section>

          <section className="card pad">
            <div className="panel-head">
              <div>
                <div className="overline">Step 2</div>
                <h3>Phone link</h3>
                <p>The phone captures RAW frames. This PC solves the numbers and writes the report.</p>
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
                    <Chip tone="muted">
                      Bridge v{hello.bridgeVersion ?? '—'} · port {link?.port ?? 8787}
                    </Chip>
                  </div>
                </div>
                {!rawOk && (
                  <div style={{ marginTop: 12 }}>
                    <Note tone="bad" icon="alert">
                      This phone camera does not offer RAW_SENSOR and MANUAL_SENSOR. It cannot take meter readings. Use another phone.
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
                  <p>
                    “Set up USB link” runs <span className="mono">adb forward tcp:8787 tcp:8787</span> using Android SDK Platform Tools. If adb is elsewhere, set{' '}
                    <span className="mono">VINCENT_ADB</span> to the full path of adb.exe.
                  </p>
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

          <section className="card action-bar">
            {!canContinue && <span className="action-hint">{stepReason}</span>}
            <button type="button" className="btn primary lg" disabled={!canContinue} onClick={() => setStep('target')}>
              Continue <Icon name="arrowRight" />
            </button>
          </section>
        </div>
      )}

      {step === 'target' && (
        <div className="stack setup-stack">
          <section className="card pad">
            <div className="panel-head">
              <div>
                <div className="overline">Target</div>
                <h3>Choose a target</h3>
                <p>The target sets the tone curve the report compares against. HDR10 and HLG are not supported.</p>
              </div>
            </div>
            <div className="choose-grid">
              {TARGETS.map((t) => {
                const selected = !t.hdr && t.id === targetId;
                return (
                  <button
                    type="button"
                    key={t.id}
                    className={`choice ${selected ? 'selected' : ''} ${t.hdr ? 'disabled' : ''}`}
                    disabled={t.hdr}
                    onClick={() => setTargetId(t.id)}
                  >
                    <div className="title">
                      <span>{t.name}</span>
                      {t.hdr ? <Chip tone="muted">Not in this build</Chip> : <SelectDot on={selected} />}
                    </div>
                    <div className="desc">{t.description}</div>
                    <div className="tags">
                      <Chip tone="muted">{t.whiteName}</Chip>
                      <Chip tone="muted">{curveName(t)}</Chip>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {!connected && (
            <Note tone="bad" icon="alert">
              The phone is not connected. Go back to step 1 and press “Set up USB link”.
            </Note>
          )}

          <section className="card pad">
            <div className="panel-head">
              <div>
                <div className="overline">Session summary</div>
                <h3>
                  {display?.label ?? 'Display'} · {target?.name ?? '—'}
                </h3>
                <p>
                  {patternCount} patches · {LIVE_LIMITS.framesPerPatch} RAW frames each · {hello?.device ?? 'phone'} camera {caps.cameraId ?? '—'}
                </p>
              </div>
              <Chip tone="violet">Level C · diagnostic</Chip>
            </div>
            <Note tone="warn" icon="alert">
              <b>Tone only.</b> The report gives the black-subtracted curve relative to native white. It makes no ΔE, cd/m², white point or gamut claims. Optional
              profile export uses the measured gray curve, plus per-channel curves only when additivity passes, and assumes sRGB primaries and D65 white.
            </Note>
            <details className="disclosure-inline">
              <summary>How the session runs</summary>
              <p>
                {patternCount} patches go full screen: {LIVE_GRAY_VALUES.length} grays, {LIVE_CHANNEL_LEVELS.length} drive levels per colour channel, then white again
                to check drift. Exposure adapts per patch from {LIVE_LIMITS.minExposureMs}–{LIVE_LIMITS.maxExposureMs} ms toward a {Math.round(LIVE_LIMITS.targetPeak * 100)}%
                peak. The display gamma ramp is set to identity and read back before measuring, then restored afterwards. The app installs nothing by itself.
              </p>
            </details>
          </section>

          <section className="card action-bar">
            <button type="button" className="btn subtle" onClick={() => setStep('setup')}>
              <Icon name="arrowLeft" /> Back
            </button>
            <button type="button" className="btn primary lg" onClick={() => void start()} disabled={!ready || !placed}>
              <Icon name="play" /> Start live session
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
