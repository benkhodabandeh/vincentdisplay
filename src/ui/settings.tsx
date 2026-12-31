import { useEffect, useState } from 'react';
import { BRAND } from '../core/brand';
import { REPOSITORY_URL, compareVersions } from '../core/update';
import { Chip, Note, Spinner } from './common';
import { Icon, type IconName } from './icons';
import type { Prefs } from './store';

type UpdateState = {
  tone?: 'ok' | 'bad';
  icon: IconName;
  text: string;
  url?: string;
  linkLabel?: string;
};

export function Settings({
  prefs,
  onPrefs,
  live = false,
  reportsCount,
  anchorsCount,
  onClearReports,
  onClearAnchors,
  onReplayTutorial,
  notify,
}: {
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  live?: boolean;
  reportsCount: number;
  anchorsCount: number;
  onClearReports: () => void;
  onClearAnchors?: () => void;
  onReplayTutorial?: () => void;
  notify: (msg: string, tone?: 'ok' | 'bad') => void;
}) {
  const [logPath, setLogPath] = useState('');
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const hasStoredData = reportsCount > 0 || (!live && anchorsCount > 0);

  useEffect(() => {
    if (!live) return;
    void window.vincent
      ?.getLogPath()
      .then(setLogPath)
      .catch(() => {});
  }, [live]);

  const checkUpdate = async () => {
    const api = window.vincent;
    if (!api || updateBusy) return;
    setUpdateBusy(true);
    setUpdate(null);
    try {
      const res = await api.checkUpdate();
      if (!res.ok) {
        setUpdate({ tone: 'bad', icon: 'alert', text: res.error || 'The update check failed.' });
        return;
      }
      if (!res.latest) {
        setUpdate({
          icon: 'info',
          text: 'No release has been published on GitHub yet.',
          url: res.url,
          linkLabel: 'Open GitHub releases',
        });
        return;
      }
      if (compareVersions(res.latest, res.current) > 0) {
        setUpdate({
          tone: 'ok',
          icon: 'download',
          text: `Version ${res.latest} is available. You have version ${res.current}.`,
          url: res.url,
          linkLabel: 'Open the release page',
        });
      } else {
        setUpdate({
          tone: 'ok',
          icon: 'check',
          text: `Vincent Display is up to date. You have version ${res.current}, the latest published version.`,
        });
      }
    } catch (e) {
      setUpdate({ tone: 'bad', icon: 'alert', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setUpdateBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Preferences</div>
          <h1 className="display">
            Settings<em>.</em>
          </h1>
        </div>
        <Chip tone="muted">v{__APP_VERSION__}</Chip>
      </div>

      <div className="settings-grid">
        <section className="card pad" aria-labelledby="settings-build-title">
          <h3 id="settings-build-title">This build</h3>
          {live ? (
            <>
              <p>
                Live RAW capture from your phone over Wi-Fi or hotspot, tone and colour checks, quality gates and saved reports all run for real here.
              </p>
              <details className="disclosure-inline">
                <summary>What the levels mean in the live app</summary>
                <p>
                  <b>Level C · tone diagnostic.</b> Relative tone curve and, when additivity passes, channel balance. No ΔE, nits, white point or gamut claims.
                </p>
                <p>
                  <b>Level B · colour estimate.</b> The camera is fitted to the display’s own factory ICC/EDID anchor and checked on held-out patches. White point,
                  CCT, primaries, gamut coverage and grey neutrality are estimates with uncertainty — not colorimeter measurements. Display drift since the factory
                  profile cannot be separated from real error without a reference instrument.
                </p>
                <p>
                  <b>Not in this build:</b> Level A (reference-colorimeter anchored calibration), HDR10 / HLG targets and anchored profiles from a live session.
                  Level C can export a tone profile from the measured curves and set it in Windows Color Management only when you press that button.
                </p>
              </details>
            </>
          ) : (
            <>
              <p>
                The colour science, display model, solver, 3D LUT builder, quality gates and report system are real and covered by tests. This browser preview uses a
                simulated display, phone camera and anchor.
              </p>
              <details className="disclosure-inline">
                <summary>What the simulated levels mean</summary>
                <p>
                  <b>Level A</b> adds a simulated reference measurement so absolute white point, luminance, gamut and ΔE can be claimed. <b>Level B</b> builds the matrix
                  from a modelled phone sensitivity and display spectral file. <b>Level C</b> is unanchored and diagnostic only.
                </p>
              </details>
            </>
          )}
          {onReplayTutorial && (
            <>
              <div className="divider" />
              <div className="settings-row">
                <div>
                  <div className="label">Tutorial and tips</div>
                  <div className="meta">Replay the introduction, or bring back in-app tips you hid.</div>
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="btn subtle sm" onClick={onReplayTutorial}>
                    <Icon name="play" /> Replay tutorial
                  </button>
                  <button
                    type="button"
                    className="btn subtle sm"
                    disabled={(prefs.dismissedTips ?? []).length === 0}
                    onClick={() => {
                      onPrefs({ ...prefs, dismissedTips: [] });
                      notify('In-app tips are shown again');
                    }}
                  >
                    <Icon name="sparkle" /> Show tips again
                  </button>
                </div>
              </div>
            </>
          )}
          <div className="settings-about">
            <span>Developed by <strong>{BRAND.creator}</strong></span>
            <a href={REPOSITORY_URL} target="_blank" rel="noreferrer">
              <code>github.com/{BRAND.repo}</code>
            </a>
          </div>
        </section>

        <section className="card pad" aria-labelledby="settings-updates-title">
          <h3 id="settings-updates-title">Updates</h3>
          <p>Check GitHub for a newer version. This only reads the latest release information; nothing is uploaded.</p>
          <div className="settings-row">
            <div>
              <div className="label">Installed version</div>
              <div className="meta">v{__APP_VERSION__} · Windows</div>
            </div>
            {window.vincent?.checkUpdate ? (
              <button type="button" className="btn primary sm" onClick={() => void checkUpdate()} disabled={updateBusy}>
                {updateBusy ? <Spinner /> : <Icon name="refresh" />} {updateBusy ? 'Checking…' : 'Check for updates'}
              </button>
            ) : (
              <span className="meta">Open the Windows app to check for updates.</span>
            )}
          </div>
          {update && (
            <div style={{ marginTop: 12 }}>
              <Note tone={update.tone} icon={update.icon}>
                {update.text}
                {update.url && update.linkLabel && (
                  <>
                    {' '}
                    <a className="link-inline" href={update.url} target="_blank" rel="noreferrer">
                      {update.linkLabel}
                    </a>
                  </>
                )}
              </Note>
            </div>
          )}
        </section>

        <section className="card pad" aria-labelledby="settings-data-title">
          <h3 id="settings-data-title">Data on this device</h3>
          <div className="settings-row">
            <div>
              <div className="label">Saved reports{live ? '' : ' and anchors'}</div>
              <div className="meta">
                {reportsCount} report{reportsCount === 1 ? '' : 's'}
                {live ? '' : ` and ${anchorsCount} anchor${anchorsCount === 1 ? '' : 's'}`} in local app storage
              </div>
            </div>
            <button
              type="button"
              className="btn danger sm"
              disabled={!hasStoredData}
              onClick={() => {
                onClearReports();
                if (!live) onClearAnchors?.();
                notify(live ? 'Saved reports cleared' : 'Saved reports and anchors cleared');
              }}
            >
              {live ? 'Clear saved reports' : 'Clear reports and anchors'}
            </button>
          </div>
          <div className="divider" />
          <Note icon="info">
            Vincent Display does not upload anything. Reports, preferences and logs stay on this computer.
          </Note>
        </section>

        {live ? (
          <section className="card pad settings-wide" aria-labelledby="settings-diag-title">
            <h3 id="settings-diag-title">Diagnostics</h3>
            <div className="settings-row">
              <div style={{ minWidth: 0, flex: '1 1 320px' }}>
                <div className="label">App log</div>
                <div className="meta mono" style={{ wordBreak: 'break-all' }}>
                  {logPath || '—'}
                </div>
                <div className="meta">
                  Phone discovery and link traffic, patch window actions and session events. The Android app also writes{' '}
                  <code>/sdcard/Android/data/com.benkhodabandeh.vincent/files/logs/vincent.log</code> on the phone.
                </div>
              </div>
              <button type="button" className="btn subtle sm" onClick={() => void window.vincent?.showLog()}>
                <Icon name="report" /> Show log file
              </button>
            </div>
          </section>
        ) : (
          <section className="card pad settings-wide" aria-labelledby="settings-pace-title">
            <h3 id="settings-pace-title">Session pacing</h3>
            <div className="settings-row">
              <div>
                <div className="label">Animation speed</div>
                <div className="meta">Only changes how fast patch readings are shown. Results are identical because the simulator is deterministic.</div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className={`btn ${prefs.pace === 'standard' ? 'primary' : 'subtle'} sm`}
                  onClick={() => onPrefs({ ...prefs, pace: 'standard' })}
                >
                  Standard
                </button>
                <button
                  type="button"
                  className={`btn ${prefs.pace === 'fast' ? 'primary' : 'subtle'} sm`}
                  onClick={() => onPrefs({ ...prefs, pace: 'fast' })}
                >
                  Fast
                </button>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
