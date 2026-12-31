import { useCallback, useEffect, useRef, useState } from 'react';
import type { ColourReport } from '../core/camera-colour';
import { COLOUR_PATCHES, runColourSession, type ColourProgress } from '../core/colour-session';
import { anchorFromDiscovery, assumedAnchor, type AnchorDiscovery, type DisplayAnchor } from '../core/display-anchor';
import type { LinkStatus, LiveDisplay, LiveHello, LiveTransport, UsbSetupResult } from '../core/live';
import { Chip, Note, SelectDot, Spinner } from './common';
import { ColourReportView } from './ColourReportView';
import { Icon } from './icons';
import { PlacementGuide } from './PlacementGuide';
import { cssRgb, downloadText, sleep } from './util';

type Step = 'setup' | 'run' | 'result';

const MONO: React.CSSProperties = { fontFamily: 'JetBrains Mono Variable, monospace', fontSize: 12, color: 'var(--text-3)' };

interface RunState {
  phase: 'prepare' | 'measure' | 'solve' | 'done';
  pass: number;
  passes: number;
  index: number;
  total: number;
  patchLabel: string;
  signal: [number, number, number];
  exposureMs?: number;
  message?: string;
  log: string[];
}

const BLANK_RUN: RunState = {
  phase: 'prepare',
  pass: 1,
  passes: 2,
  index: 0,
  total: COLOUR_PATCHES.length * 2,
  patchLabel: '',
  signal: [0, 0, 0],
  log: [],
};

const PASSES = 2;

function xy(v: { x: number; y: number }): string {
  return `${v.x.toFixed(4)}, ${v.y.toFixed(4)}`;
}

export function ColourMeasure({
  onReport,
  notify,
}: {
  onReport?: (report: ColourReport) => void;
  notify: (msg: string, tone?: 'ok' | 'bad' | 'info') => void;
}) {
  const [step, setStep] = useState<Step>('setup');
  const [displays, setDisplays] = useState<LiveDisplay[]>([]);
  const [displayId, setDisplayId] = useState<number | null>(null);
  const [link, setLink] = useState<LinkStatus | null>(null);
  const [linkBusy, setLinkBusy] = useState<'usb' | 'connect' | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<DisplayAnchor | null>(null);
  const [anchorError, setAnchorError] = useState<string | null>(null);
  const [anchorLoading, setAnchorLoading] = useState(false);
  const [anchorInfo, setAnchorInfo] = useState<AnchorDiscovery | null>(null);
  const [placed, setPlaced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rampNote, setRampNote] = useState<string | null>(null);
  const [run, setRun] = useState<RunState>(BLANK_RUN);
  const [result, setResult] = useState<ColourReport | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadDisplays = useCallback(async () => {
    const api = window.vincent;
    if (!api) return;
    try {
      const list = await api.getDisplays();
      setDisplays(list);
      setDisplayId((cur) => {
        if (cur !== null && list.some((d) => d.id === cur)) return cur;
        return (list.find((d) => d.primary) ?? list[0])?.id ?? null;
      });
    } catch {
      setDisplays([]);
    }
  }, []);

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
    if (!api) return;
    setAnchorLoading(true);
    setAnchorError(null);
    try {
      const discovery = await api.getDisplayAnchor();
      setAnchorInfo(discovery);
      // A factory profile or EDID is optional: without one the estimate runs
      // with the standard sRGB/D65 primaries as a labelled assumption.
      const a = discovery.ok ? anchorFromDiscovery(discovery) : null;
      setAnchor(a ?? assumedAnchor('srgb'));
      setAnchorError(null);
    } catch (e) {
      setAnchor(assumedAnchor('srgb'));
      setAnchorError(null);
      setAnchorInfo(null);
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
    document.getElementById('vd-content')?.scrollTo({ top: 0 });
  }, [step]);

  const display = displays.find((d) => d.id === displayId) ?? null;
  const hello: LiveHello | null = link?.hello ?? null;
  const caps = hello?.capabilities ?? {};
  const connected = Boolean(link?.connected && hello);
  const rawOk = Boolean(caps.rawSupported && caps.manualSensor);
  const matricesPresent = Boolean(caps.colourMatrices);
  const ready = Boolean(display && anchor && connected && rawOk);
  const canStart = ready && placed;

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
    if (!api || !d || !anchor) return;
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
      const report = await runColourSession({
        transport,
        anchor,
        showPatch: async (signal) => {
          await api.patchSet({ r: signal[0], g: signal[1], b: signal[2] });
        },
        onProgress: (p: ColourProgress) => {
          if (ctrl.signal.aborted) return;
          setRun((cur) => ({
            phase: p.phase,
            pass: p.pass,
            passes: p.passes,
            index: p.index,
            total: p.total || cur.total,
            patchLabel: p.patch?.label ?? cur.patchLabel,
            signal: p.patch ? [p.patch.signal[0], p.patch.signal[1], p.patch.signal[2]] : cur.signal,
            exposureMs: p.exposureMs ?? cur.exposureMs,
            message: p.message,
            log: cur.log,
          }));
        },
        log: (line) => {
          if (ctrl.signal.aborted) return;
          setRun((cur) => ({ ...cur, log: [...cur.log.slice(-60), line] }));
        },
        signal: ctrl.signal,
        passes: PASSES,
      });
      setResult(report);
      onReport?.(report);
      setStep('result');
      notify(report.trusted ? 'Colour estimate saved.' : 'Colour estimate saved, but validation failed.', report.trusted ? 'ok' : 'bad');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const cancelled = ctrl.signal.aborted || /cancelled/i.test(msg);
      setError(cancelled ? 'Session cancelled. No colour report was saved.' : msg);
      setRampNote(null);
      setRun(BLANK_RUN);
      setStep('setup');
      notify(cancelled ? 'Session cancelled.' : 'Colour session stopped. Read the message on screen.', cancelled ? 'ok' : 'bad');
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

  const exportJson = () => {
    if (!result) return;
    const stamp = result.createdAt.replace(/[:.]/g, '-');
    downloadText(`vincent-colour-estimate-${stamp}.json`, JSON.stringify(result, null, 2), 'application/json');
  };

  const copyJson = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
      notify('Colour report JSON copied to the clipboard');
    } catch {
      notify('Clipboard is not available. Use Export JSON instead.', 'bad');
    }
  };

  /* ------------------------------------------------------------ */
  /* Result view                                                   */
  /* ------------------------------------------------------------ */
  if (step === 'result' && result) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Colour estimate · Level B</div>
            <h1 className="display">
              Colour <em>estimate.</em>
            </h1>
            <p className="lede">
              {display?.name ?? 'Display'} · measured through {hello?.device ?? 'the phone'} · anchored to the display’s factory profile · estimate, not a colorimeter
              measurement
            </p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Chip tone="info">Level B · estimate</Chip>
            <Chip tone={result.trusted ? 'ok' : 'bad'}>{result.trusted ? 'Validated' : 'Not validated'}</Chip>
          </div>
        </div>
        <ColourReportView
          report={result}
          actions={
            <>
              <button className="btn primary" onClick={reset}>
                <Icon name="plus" /> New measurement
              </button>
              <button
                className="btn subtle"
                onClick={() => {
                  exportJson();
                  notify('Colour report exported as JSON');
                }}
              >
                <Icon name="download" /> Export JSON
              </button>
              <button className="btn ghost sm" onClick={() => void copyJson()}>
                Copy JSON
              </button>
            </>
          }
        />
        {rampNote && (
          <Note tone="warn" icon="alert">
            {rampNote}
          </Note>
        )}
      </div>
    );
  }

  /* ------------------------------------------------------------ */
  /* Running view                                                  */
  /* ------------------------------------------------------------ */
  if (step === 'run') {
    const fraction = run.total > 0 ? Math.min(1, run.index / run.total) : 0;
    const heading =
      run.phase === 'prepare'
        ? 'Starting the measurement'
        : run.phase === 'solve'
          ? 'Fitting the colour model'
          : run.phase === 'done'
            ? 'Closing'
            : `Measuring patch ${Math.min(run.index + 1, run.total)} of ${run.total}`;
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Colour estimate · measuring</div>
            <h1 className="display">
              Hold <em>still.</em>
            </h1>
            <p className="lede">
              {display?.name ?? 'Display'} → {hello?.device ?? 'phone'} over USB · {COLOUR_PATCHES.length} patches × {PASSES} passes · Level B estimate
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
                {run.phase === 'measure' ? ` · pass ${run.pass} of ${run.passes}` : ''} · exposure {run.exposureMs !== undefined ? `${run.exposureMs.toFixed(1)} ms` : '—'}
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
                <div className="k">Patch</div>
                <div className="v">
                  {Math.min(run.index, run.total)}
                  <small> / {run.total}</small>
                </div>
              </div>
              <div className="readout">
                <div className="k">Pass</div>
                <div className="v">
                  {run.pass}
                  <small> / {run.passes}</small>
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
              Do not move the phone, change the room lighting or use the mouse. The patch window fills {display?.name ?? 'the chosen display'} until the session ends.
            </span>
          </div>
          <div style={{ marginTop: 14 }}>
            <Note tone="warn" icon="alert">
              Each patch is shown for about half a second and read as 8 RAW frames. If a patch clips, exposure is lowered and the patch is read again. Two
              near-black frames in a row stop the session without saving a report.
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
          : 'Confirm the phone placement to continue.';

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Colour estimate · Level B</div>
          <h1 className="display">
            Colour <em>estimate.</em>
          </h1>
          <p className="lede">
            Estimate white point, primaries, gamut coverage and grey neutrality with the phone camera, anchored to this panel’s factory ICC/EDID profile.
          </p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Chip tone="info">Camera + factory profile</Chip>
          <Chip tone="muted">
            {COLOUR_PATCHES.length * PASSES} readings · not a colorimeter
          </Chip>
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
              <h3>Display & factory anchor</h3>
              <p>Patches fill the chosen display. The anchor comes from its registered EDID and factory ICC profile.</p>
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
          {display && !display.primary && (
            <div style={{ marginTop: 14 }}>
              <Note tone="warn" icon="alert">
                A secondary display is selected, but the anchor is read from the system’s primary panel. If this is a different panel the anchor does not apply —
                make it primary or measure the primary panel instead.
              </Note>
            </div>
          )}

          <div className="divider" />

          <div className="subhead">
            <h4>Factory anchor</h4>
            <button type="button" className="btn ghost sm" onClick={() => void loadAnchor()} disabled={anchorLoading}>
              <Icon name="refresh" /> Re-read anchor
            </button>
          </div>

          {anchorLoading && (
            <div className="row" style={{ gap: 10, color: 'var(--text-3)', fontSize: 13 }}>
              <Spinner /> Reading EDID and factory ICC profiles…
            </div>
          )}

          {!anchorLoading && anchorError && (
            <>
              <Note tone="bad" icon="alert">
                {anchorError}
              </Note>
              <div className="row" style={{ gap: 10, marginTop: 12 }}>
                <button type="button" className="btn subtle sm" onClick={() => void loadAnchor()}>
                  <Icon name="refresh" /> Try again
                </button>
              </div>
            </>
          )}

          {!anchorLoading && anchor && (
            <>
              <div className="anchor-summary">
                <span className="anchor-source">{anchor.sourceLabel}</span>
                {anchorInfo && (
                  <span className="anchor-count">
                    {anchorInfo.edids?.length ?? 0} EDID{anchorInfo.edids?.length === 1 ? '' : 's'} · {anchorInfo.profiles?.length ?? 0} profile
                    {anchorInfo.profiles?.length === 1 ? '' : 's'} inspected
                  </span>
                )}
              </div>
              <dl className="fact-list two-col">
                <div>
                  <dt>Panel (EDID)</dt>
                  <dd>{anchor.edidName ?? '—'}</dd>
                </div>
                <div>
                  <dt>Profile file</dt>
                  <dd>{anchor.iccFileName ?? '—'}</dd>
                </div>
                <div>
                  <dt>White point · xy</dt>
                  <dd>{xy(anchor.white)}</dd>
                </div>
                <div>
                  <dt>White luminance</dt>
                  <dd>{anchor.whiteLuminanceNits != null ? `${anchor.whiteLuminanceNits.toFixed(1)} cd/m² (profile tag)` : '—'}</dd>
                </div>
                <div className="fact-wide">
                  <dt>Native primaries</dt>
                  <dd>
                    R {xy(anchor.primaries.red)} · G {xy(anchor.primaries.green)} · B {xy(anchor.primaries.blue)}
                  </dd>
                </div>
              </dl>
              {anchor.nominal && (
                <div style={{ marginTop: 12 }}>
                  <Note tone="warn" icon="alert">
                    Only EDID coordinates were available; they are nominal panel timings, not a unit-measured profile. Absolute gamut and white claims carry extra
                    uncertainty.
                  </Note>
                </div>
              )}
              {anchor.warnings.length > 0 && (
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
              <p>The phone captures RAW frames over USB. This PC fits the estimate and checks it on held-out patches.</p>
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
                  <Chip tone="muted">{matricesPresent ? 'Phone colour matrices: cross-check only' : 'Phone colour matrices: not published'}</Chip>
                </div>
              </div>
              {!rawOk && (
                <div style={{ marginTop: 12 }}>
                  <Note tone="bad" icon="alert">
                    This phone camera does not offer RAW_SENSOR and MANUAL_SENSOR. It cannot take colour readings. Use another phone.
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
              <div className="overline">Before you start</div>
              <h3>What this estimates</h3>
              <p>
                {COLOUR_PATCHES.length} patches × {PASSES} passes give an estimate of white point and CCT, primaries, gamut coverage and grey neutrality. The report
                adds held-out validation gates and uncertainty.
              </p>
            </div>
            <Chip tone="info">Level B · estimate</Chip>
          </div>
          <Note tone="warn" icon="alert">
            <b>Estimate, not a colorimeter measurement.</b> The camera’s spectral sensitivity differs from the CIE observer, and the anchor is the panel’s factory
            profile — not a fresh reference reading. Validated means the held-out checks passed; it does not mean certified.
          </Note>
          <details className="disclosure-inline">
            <summary>How patches and checks work</summary>
            <p>
              White, red, green and blue fit a 3×3 camera → XYZ matrix. Yellow, cyan, magenta and 75 / 50 / 25% greys are held-out checks. Each patch uses 8 adapted
              RAW frames; the second pass measures repeatability. The phone’s own factory colour matrices are shown only as a cross-check and are never used for the
              estimate.
            </p>
          </details>
        </section>

        <section className="card action-bar">
          {!canStart && <span className="action-hint">{stepReason}</span>}
          <button type="button" className="btn primary lg" onClick={() => void start()} disabled={!canStart}>
            <Icon name="play" /> Start colour measurement
          </button>
        </section>
      </div>
    </div>
  );
}
