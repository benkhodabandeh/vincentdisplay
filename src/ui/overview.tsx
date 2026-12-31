import { useCallback, useEffect, useState } from 'react';
import type { LinkStatus, LiveDisplay } from '../core/live';
import { TARGETS } from '../core/session';
import { VIRTUAL_DISPLAYS } from '../core/simulator';
import { Chip, DeviceGlyph, Note, Spinner } from './common';
import { Icon } from './icons';
import type { ColourReportRecord, ReportRecord } from './store';
import { de2, fmtDateTime } from './util';

type Latest =
  | { kind: 'tone'; id: string; title: string; meta: string; createdAt: string; metricLabel: string; metric: string; status: string; tone: 'ok' | 'bad' | 'violet' }
  | { kind: 'colour'; id: string; title: string; meta: string; createdAt: string; metricLabel: string; metric: string; status: string; tone: 'ok' | 'bad' | 'info' };

function latestReport(reports: ReportRecord[], colourReports: ColourReportRecord[]): Latest | null {
  const tone: Latest | null = reports[0]
    ? {
        kind: 'tone',
        id: reports[0].id,
        title: `${reports[0].result.display.name} · ${reports[0].result.target.name}`,
        meta: `Level ${reports[0].result.level}${reports[0].result.simulated ? ' · simulated' : ' · live'} · ${fmtDateTime(reports[0].createdAt)}`,
        createdAt: reports[0].createdAt,
        metricLabel: reports[0].result.diagnostic ? 'Measured gamma' : 'Avg ΔE after',
        metric: reports[0].result.after ? de2(reports[0].result.after.overallAvg) : reports[0].result.diagnostic ? reports[0].result.diagnostic.measuredGamma.toFixed(2) : '—',
        status:
          reports[0].result.verdict === 'pass' ? 'Passed' : reports[0].result.verdict === 'fail' ? 'Gate failed' : 'Diagnostic only',
        tone: reports[0].result.verdict === 'pass' ? 'ok' : reports[0].result.verdict === 'fail' ? 'bad' : 'violet',
      }
    : null;
  const colour: Latest | null = colourReports[0]
    ? {
        kind: 'colour',
        id: colourReports[0].id,
        title: 'Colour estimate',
        meta: `Level B · camera + factory profile · ${fmtDateTime(colourReports[0].createdAt)}`,
        createdAt: colourReports[0].createdAt,
        metricLabel: 'Held-out ΔE₀₀',
        metric: de2(colourReports[0].report.validation.medianChromaDE),
        status: colourReports[0].report.trusted ? 'Validated' : 'Not validated',
        tone: colourReports[0].report.trusted ? 'ok' : 'bad',
      }
    : null;
  if (!tone) return colour;
  if (!colour) return tone;
  return Date.parse(colour.createdAt) > Date.parse(tone.createdAt) ? colour : tone;
}

export function Overview({
  reports,
  colourReports,
  anchorsCount,
  live = false,
  onStart,
  onColour,
  onOpenDisplays,
  onPickDisplay,
  onOpenReport,
  onOpenReports,
}: {
  reports: ReportRecord[];
  colourReports: ColourReportRecord[];
  anchorsCount: number;
  live?: boolean;
  onStart: () => void;
  onColour: () => void;
  onOpenDisplays: () => void;
  onPickDisplay: (id: string | number) => void;
  onOpenReport: (kind: 'tone' | 'colour', id: string) => void;
  onOpenReports: () => void;
}) {
  const latest = latestReport(reports, colourReports);
  const totalReports = reports.length + colourReports.length;
  const api = window.vincent;

  const [displays, setDisplays] = useState<LiveDisplay[]>([]);
  const [link, setLink] = useState<LinkStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!api || !live) return;
    try {
      setLink(await api.linkStatus());
      setDisplays(await api.getDisplays());
    } catch {
      // Keep the previous state; errors are shown from the setup buttons.
    }
  }, [api, live]);

  useEffect(() => {
    if (!live) return;
    void refresh();
    const t = window.setInterval(() => {
      void api?.linkStatus().then(setLink).catch(() => {});
    }, 2000);
    return () => window.clearInterval(t);
  }, [api, live, refresh]);

  const setupLink = async () => {
    if (!api || busy) return;
    setBusy(true);
    setLinkError(null);
    const usb = await api.usbSetup();
    if (!usb.ok) {
      setBusy(false);
      setLinkError(usb.error || 'The USB link could not be set up.');
      await refresh();
      return;
    }
    const res = await api.linkConnect();
    setBusy(false);
    await refresh();
    if (!res.ok) setLinkError(res.error || 'The phone did not answer.');
  };

  const connectOnly = async () => {
    if (!api || busy) return;
    setBusy(true);
    setLinkError(null);
    const res = await api.linkConnect();
    setBusy(false);
    await refresh();
    if (!res.ok) setLinkError(res.error || 'The phone did not answer.');
  };

  const connected = Boolean(link?.connected && link.hello);
  const hello = link?.hello ?? null;
  const caps = hello?.capabilities;
  const rawOk = Boolean(caps?.rawSupported && caps?.manualSensor);
  const deviceName = hello?.device ?? 'Phone';

  const heading = live ? (connected ? `${deviceName} is ready.` : 'Connect a phone.') : 'Preview workspace.';
  const lede = live
    ? connected
      ? 'Choose a measurement to begin. The phone captures RAW signal; this PC solves the numbers and states what they may claim.'
      : 'Connect your Android phone over USB to take live readings. Without a phone, the live app cannot measure.'
    : 'Explore the full workflow with simulated displays and a simulated RAW camera. Nothing in this browser preview is a live measurement.';

  return (
    <div className="page home-page">
      <div className="page-head home-head">
        <div>
          <div className="eyebrow">{live ? 'Home · live hardware' : 'Home · simulator'}</div>
          <h1 className="display">{heading}</h1>
          <p className="lede">{lede}</p>
        </div>
        <div className="home-actions">
          {live ? (
            connected ? (
              <>
                <button type="button" className="btn primary lg" onClick={onStart}>
                  <Icon name="gauge" /> Tone check
                </button>
                <button type="button" className="btn subtle lg" onClick={onColour}>
                  <Icon name="target" /> Colour estimate
                </button>
              </>
            ) : null
          ) : (
            <>
              <button type="button" className="btn primary lg" onClick={onStart}>
                <Icon name="play" /> Try a simulated session
              </button>
              <button type="button" className="btn subtle lg" onClick={onOpenReports}>
                <Icon name="report" /> Reports
              </button>
            </>
          )}
        </div>
      </div>

      {live && !connected && (
        <section className="card pad setup-focus" aria-labelledby="connect-phone-title">
          <div className="panel-head">
            <div>
              <h2 id="connect-phone-title" className="card-title">
                Connect your phone
              </h2>
              <p>USB cable · USB debugging on · the Vincent app open on the phone.</p>
            </div>
            <Chip tone={busy ? 'gold' : 'muted'} pulse={busy}>
              {busy ? 'Working…' : 'Not connected'}
            </Chip>
          </div>
          <div className="row wrap" style={{ gap: 10 }}>
            <button type="button" className="btn primary" onClick={() => void setupLink()} disabled={busy}>
              {busy ? <Spinner /> : <Icon name="phone" />} {busy ? 'Setting up…' : 'Set up USB link'}
            </button>
            <button type="button" className="btn subtle" onClick={() => void connectOnly()} disabled={busy}>
              <Icon name="refresh" /> Connect phone
            </button>
            <button type="button" className="btn ghost sm" onClick={() => void refresh()}>
              Refresh
            </button>
          </div>
          {linkError && (
            <div style={{ marginTop: 14 }}>
              <Note tone="bad" icon="alert">
                {linkError}
              </Note>
            </div>
          )}
          <details className="disclosure-inline">
            <summary>How to enable USB debugging</summary>
            <ol>
              <li>Connect the phone with a USB cable and unlock it.</li>
              <li>
                Settings → About phone → tap <b>Build number</b> 7 times, then turn on <b>USB debugging</b> in Developer options.
              </li>
              <li>Choose File transfer in the USB notification and allow this computer's debugging prompt.</li>
              <li>Open the Vincent app on the phone, then press Set up USB link above.</li>
            </ol>
          </details>
        </section>
      )}

      <div className="home-grid">
        <section className="card pad home-panel" aria-labelledby="home-phone-title">
          <div className="panel-head">
            <div>
              <div className="overline">{live ? 'Meter' : 'Simulated meter'}</div>
              <h2 id="home-phone-title" className="card-title">
                {live ? (connected ? deviceName : 'No phone connected') : 'Virtual RAW camera'}
              </h2>
            </div>
            <Chip tone={live ? (connected ? 'ok' : 'muted') : 'info'} pulse={live && connected}>
              {live ? (connected ? 'Connected' : 'Waiting') : 'Simulator'}
            </Chip>
          </div>
          {live ? (
            connected && hello ? (
              <>
                <dl className="fact-list">
                  <div>
                    <dt>Camera</dt>
                    <dd>
                      {caps?.cameraId ?? '—'} · {caps?.hardwareLevel ?? 'UNKNOWN'} · RAW {caps?.cfa ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>Capture path</dt>
                    <dd style={{ color: rawOk ? 'var(--ok)' : 'var(--bad)' }}>
                      {rawOk ? 'RAW_SENSOR + MANUAL_SENSOR' : 'RAW or manual control missing'}
                    </dd>
                  </div>
                  <div>
                    <dt>Bridge</dt>
                    <dd>
                      v{hello.bridgeVersion ?? '—'} · port {link?.port ?? 8787}
                    </dd>
                  </div>
                </dl>
                {!rawOk && (
                  <Note tone="bad" icon="alert">
                    This phone camera does not offer RAW_SENSOR and MANUAL_SENSOR. It cannot take meter readings.
                  </Note>
                )}
                <button type="button" className="btn ghost sm home-panel-link" onClick={onOpenDisplays}>
                  Displays & phone details <Icon name="arrowRight" />
                </button>
              </>
            ) : (
              <p className="panel-copy">
                Plug in the phone, keep the Vincent app open on its Meter tab, then use <b>Set up USB link</b> above. The phone sends RAW readings only; it never
                claims colour accuracy.
              </p>
            )
          ) : (
            <>
              <dl className="fact-list">
                <div>
                  <dt>Camera</dt>
                  <dd>Virtual RAW RGGB · manual exposure</dd>
                </div>
                <div>
                  <dt>Anchors</dt>
                  <dd>{anchorsCount} stored on this device</dd>
                </div>
                <div>
                  <dt>Targets</dt>
                  <dd>{TARGETS.filter((t) => !t.hdr).length} SDR targets</dd>
                </div>
              </dl>
              <p className="panel-copy">Simulated Level A, B and C sessions run the same solver, quality gates and report pipeline as the desktop app.</p>
            </>
          )}
        </section>

        <section className="card pad home-panel" aria-labelledby="home-latest-title">
          <div className="panel-head">
            <div>
              <div className="overline">Latest report</div>
              <h2 id="home-latest-title" className="card-title">
                {latest ? latest.title : 'No reports yet'}
              </h2>
            </div>
            {latest && <Chip tone={latest.tone}>{latest.status}</Chip>}
          </div>
          {latest ? (
            <>
              <div className="latest-metric">
                <div>
                  <div className="overline">{latest.metricLabel}</div>
                  <div className="latest-value">{latest.metric}</div>
                </div>
                <div className="latest-meta">{latest.meta}</div>
              </div>
              <div className="row wrap" style={{ gap: 8 }}>
                <button type="button" className="btn primary" onClick={() => onOpenReport(latest.kind, latest.id)}>
                  Open report <Icon name="arrowRight" />
                </button>
                <button type="button" className="btn subtle" onClick={onOpenReports}>
                  All {totalReports} report{totalReports === 1 ? '' : 's'}
                </button>
              </div>
            </>
          ) : (
            <p className="panel-copy">
              {live
                ? 'Finished tone checks and colour estimates are saved here automatically. Nothing leaves this computer.'
                : 'Run a simulated session and its report will appear here with its trust level and gate results.'}
            </p>
          )}
        </section>
      </div>

      <div className="section-head">
        <div>
          <h2>{live ? 'Displays on this PC' : 'Virtual displays'}</h2>
          <p>{live ? 'Patches open full screen on the display you choose.' : 'Pick a simulated panel to start a session.'}</p>
        </div>
        {live && (
          <button type="button" className="btn ghost sm" onClick={onOpenDisplays}>
            Displays & phone <Icon name="arrowRight" />
          </button>
        )}
      </div>

      <section className="card home-list" aria-label={live ? 'Displays on this PC' : 'Virtual displays'}>
        {live ? (
          displays.length === 0 ? (
            <div className="empty">
              <strong>No displays detected</strong>
              Close and reopen the app, or check that Windows can see the display.
            </div>
          ) : (
            displays.map((d) => (
              <button type="button" key={d.id} className="home-list-row" onClick={() => onPickDisplay(d.id)}>
                <span className="home-list-icon">
                  <DeviceGlyph />
                </span>
                <span className="home-list-main">
                  <span className="home-list-title">
                    {d.label}
                    {d.primary && <Chip tone="gold">Primary</Chip>}
                  </span>
                  <span className="home-list-sub">
                    {d.width} × {d.height} px · {d.refreshRate || '—'} Hz · {d.colorDepth || '—'}-bit
                  </span>
                </span>
                <span className="home-list-action">
                  Tone check <Icon name="arrowRight" />
                </span>
              </button>
            ))
          )
        ) : (
          VIRTUAL_DISPLAYS.map((d) => (
            <button type="button" key={d.id} className="home-list-row" onClick={() => onPickDisplay(d.id)}>
              <span className="home-list-icon">
                <DeviceGlyph />
              </span>
              <span className="home-list-main">
                <span className="home-list-title">
                  {d.name}
                  <Chip tone="muted">{d.technology}</Chip>
                  {d.hdr && <Chip tone="gold">HDR</Chip>}
                </span>
                <span className="home-list-sub">
                  {d.size} · {d.peak} cd/m² · {d.refreshHz} Hz · {d.note}
                </span>
              </span>
              <span className="home-list-action">
                Simulate <Icon name="arrowRight" />
              </span>
            </button>
          ))
        )}
      </section>

      <details className="disclosure card">
        <summary>
          <span>What the trust levels mean</span>
          <span className="disclosure-hint">{live ? 'Level A is not available live' : 'Simulated in this preview'}</span>
        </summary>
        <div className="trust-list">
          <div className="trust-row">
            <span className="trust-letter">A</span>
            <div>
              <b>Reference-anchored</b>
              <p>
                {live
                  ? 'Not available in live sessions. Requires a reference instrument to anchor the phone; the simulator can demonstrate the workflow.'
                  : 'Simulated: a reference measurement anchors the phone so absolute white point, luminance, gamut and ΔE can be claimed.'}
              </p>
            </div>
          </div>
          <div className="trust-row">
            <span className="trust-letter b">B</span>
            <div>
              <b>{live ? 'Camera + factory-profile estimate' : 'Spectrally modelled (simulated)'}</b>
              <p>
                {live
                  ? 'The Colour page fits the phone camera to the display’s factory ICC/EDID anchor and checks held-out patches. Reported as an estimate with uncertainty — never certified.'
                  : 'Simulated: the matrix comes from modelled phone sensitivity and a display spectral file, with stated uncertainty.'}
              </p>
            </div>
          </div>
          <div className="trust-row">
            <span className="trust-letter c">C</span>
            <div>
              <b>Unanchored · diagnostic</b>
              <p>Phone only. Relative tone curve and, when additivity passes, channel balance. No ΔE, nits, white point or gamut claims.</p>
            </div>
          </div>
        </div>
      </details>
    </div>
  );
}
