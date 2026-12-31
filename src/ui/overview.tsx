import { useCallback, useEffect, useState } from 'react';
import { trustLevels } from '../core/brand';
import type { LinkStatus, LiveDisplay } from '../core/live';
import { TARGETS } from '../core/session';
import { VIRTUAL_DISPLAYS } from '../core/simulator';
import { Chip, DeviceGlyph, Note, Spinner } from './common';
import { Icon } from './icons';
import type { ColourReportRecord, Prefs, ReportRecord } from './store';
import { dismissTip, isTipDismissed, TipCard } from './Tips';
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
  prefs,
  onPrefs,
  onReplayTutorial,
  onStart,
  onOpenDisplays,
  onPickDisplay,
  onOpenReport,
  onOpenReports,
}: {
  reports: ReportRecord[];
  colourReports: ColourReportRecord[];
  anchorsCount: number;
  live?: boolean;
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  onReplayTutorial?: () => void;
  onStart: () => void;
  onOpenDisplays: () => void;
  onPickDisplay: (id: string | number) => void;
  onOpenReport: (kind: 'tone' | 'colour', id: string) => void;
  onOpenReports: () => void;
}) {
  const latest = latestReport(reports, colourReports);
  const totalReports = reports.length + colourReports.length;
  const api = window.vincent;
  const homeTipsHidden = isTipDismissed(prefs, 'home-tips');

  const [displays, setDisplays] = useState<LiveDisplay[]>([]);
  const [link, setLink] = useState<LinkStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [manualHost, setManualHost] = useState('');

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
    const found = await api.wifiSetup();
    setBusy(false);
    await refresh();
    if (!found.ok) setLinkError(found.error || 'No phone was found on your network.');
  };

  const connectOnly = async (host?: string) => {
    if (!api || busy) return;
    setBusy(true);
    setLinkError(null);
    const res = await api.linkConnect(host?.trim() || undefined);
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
      ? 'Start a calibration to check the screen tone and colour. The phone does the measuring; this PC works out the result in plain numbers.'
      : 'Connect your Android phone over Wi-Fi or a hotspot to take live readings. No cable and no phone settings are needed.'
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
              <button type="button" className="btn primary lg" onClick={onStart}>
                <Icon name="target" /> Calibration
              </button>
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
              <p>Same Wi-Fi as this PC — or the phone’s hotspot — and the Vincent app open on the phone. No cable, no phone settings.</p>
            </div>
            <Chip tone={busy ? 'gold' : 'muted'} pulse={busy}>
              {busy ? 'Searching…' : 'Not connected'}
            </Chip>
          </div>
          <ol className="inline-steps">
            <li>Connect the phone and this PC to the same Wi-Fi network — or turn on the phone’s mobile hotspot and join it from this PC.</li>
            <li>Open the Vincent app on the phone, allow the camera, and leave it open on the Meter tab.</li>
            <li>Press <b>Find my phone</b>. It normally connects in a few seconds.</li>
          </ol>
          <div className="row wrap" style={{ gap: 10, marginTop: 14 }}>
            <button type="button" className="btn primary" onClick={() => void setupLink()} disabled={busy}>
              {busy ? <Spinner /> : <Icon name="phone" />} {busy ? 'Searching for your phone…' : 'Find my phone'}
            </button>
            {link?.host && (
              <button type="button" className="btn subtle" onClick={() => void connectOnly()} disabled={busy}>
                <Icon name="refresh" /> Reconnect to {link.host}
              </button>
            )}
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
            <summary>Phone not found? Try these first</summary>
            <ol>
              <li>Wait a few seconds and press <b>Find my phone</b> again.</li>
              <li>Check the phone is on Wi-Fi (not mobile data only) and both devices show the same network name. Guest Wi-Fi often blocks devices from seeing each other.</li>
              <li>Turn off any VPN on the PC or phone for the session.</li>
              <li>No Wi-Fi network? Turn on the phone’s mobile hotspot, connect this PC to it, then press <b>Find my phone</b>.</li>
              <li>
                You can also type the address shown in the Vincent app on the phone (for example <span className="mono">192.168.1.23</span>).
              </li>
            </ol>
            <div className="link-manual">
              <label htmlFor="home-phone-address">Phone address</label>
              <div className="row" style={{ gap: 8, marginTop: 6 }}>
                <input
                  id="home-phone-address"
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
                <button type="button" className="btn subtle" onClick={() => void connectOnly(manualHost)} disabled={busy || !manualHost.trim()}>
                  Connect
                </button>
              </div>
            </div>
          </details>
        </section>
      )}

      {!homeTipsHidden && (
        <section className="card pad home-tips-card" aria-labelledby="home-tips-title">
          <div className="panel-head">
            <div>
              <div className="overline">Guidance</div>
              <h2 id="home-tips-title" className="card-title">
                {live ? 'Three tips to get a good result' : 'Three tips for this preview'}
              </h2>
            </div>
            <button type="button" className="btn ghost sm" onClick={() => dismissTip(prefs, onPrefs, 'home-tips')}>
              Hide tips
            </button>
          </div>
          <div className="tips-grid">
            {live ? (
              <>
                <TipCard icon="target" title="Where to start">
                  Connect your phone above, then press <b>Calibration</b>. Setup walks you through display, phone, placement and output format one step at a time.
                </TipCard>
                <TipCard icon="phone" title="During the measurement">
                  Dim the room, keep glare off the screen and rest the phone still. Don’t move the mouse until the patch window closes.
                </TipCard>
                <TipCard icon="check" title="Switch on the correction">
                  After the run, press <b>Set in Windows Color Management</b>. The result guide shows whether the correction is active and lets you verify it.
                </TipCard>
              </>
            ) : (
              <>
                <TipCard icon="play" title="Try the workflow">
                  Pick a virtual display below or press <b>Try a simulated session</b>. The simulator runs the same solver and report pipeline as the desktop app.
                </TipCard>
                <TipCard icon="report" title="Reports save automatically">
                  Every session is kept in <b>Reports</b> with its trust level, checks and charts. Nothing leaves this computer.
                </TipCard>
                <TipCard icon="sparkle" title="See the tour again">
                  Short on time? You can{' '}
                  {onReplayTutorial ? (
                    <button type="button" className="link-inline" onClick={onReplayTutorial}>
                      replay the tour
                    </button>
                  ) : (
                    'replay the tour'
                  )}{' '}
                  from here or from <b>Settings</b>.
                </TipCard>
              </>
            )}
          </div>
        </section>
      )}
      {homeTipsHidden && (
        <div style={{ marginBottom: 14 }}>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => onPrefs({ ...prefs, dismissedTips: (prefs.dismissedTips ?? []).filter((id) => id !== 'home-tips') })}
          >
            <Icon name="sparkle" /> Show quick tips
          </button>
        </div>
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
                    <dt>Connection</dt>
                    <dd>
                      Wi-Fi · {link?.host ?? 'connected'} : {link?.port ?? 8787} · bridge v{hello.bridgeVersion ?? '—'}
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
                Put the phone on the same Wi-Fi network (or this PC on the phone’s hotspot), keep the Vincent app open on its Meter tab, then press{' '}
                <b>Find my phone</b> above. The phone sends RAW readings only; it never claims colour accuracy.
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
                ? 'Finished calibrations are saved here automatically. Nothing leaves this computer.'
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
                  Calibration <Icon name="arrowRight" />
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
          {trustLevels(live).map((t) => (
            <div key={t.letter} className="trust-row">
              <span className={`trust-letter ${t.letter === 'A' ? '' : t.letter.toLowerCase()}`}>{t.letter}</span>
              <div>
                <b>{t.title}</b>
                <p>{t.text}</p>
              </div>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
