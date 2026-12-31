import { useState } from 'react';
import { BRAND, CREDIT } from '../core/brand';
import { compareVersions, type UpdateInfo } from '../core/update';
import { Icon, type IconName } from '../ui/icons';
import { isNative, native, waitNative } from './native';
import { Kv, Note, Spinner } from './ui';

type UpdateState = {
  tone?: 'bad';
  icon: IconName;
  text: string;
  url?: string;
  linkLabel?: string;
};

/** Settings tab for the Android capture app: version, update check, credit and repo link. */
export function MobileSettings({ live }: { live: boolean }) {
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [busy, setBusy] = useState(false);
  const canCheck = live && isNative();

  const checkUpdate = async () => {
    if (busy || !canCheck) return;
    setBusy(true);
    setUpdate(null);
    try {
      const wait = waitNative((e) => e.type === 'update', 15000);
      native.checkUpdate();
      const e = await wait;
      if (!e || e.type !== 'update') {
        setUpdate({ tone: 'bad', icon: 'alert', text: 'GitHub did not answer within 15 s. Check the internet connection and try again.' });
        return;
      }
      const res: UpdateInfo = e;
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
          icon: 'download',
          text: `Version ${res.latest} is available. You have version ${res.current}.`,
          url: res.url,
          linkLabel: 'Open the release page',
        });
      } else {
        setUpdate({
          icon: 'check',
          text: `Vincent Display is up to date. You have version ${res.current}, the latest published version.`,
        });
      }
    } catch (err) {
      setUpdate({ tone: 'bad', icon: 'alert', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="m-page m-anim">
      <div className="m-eyebrow">Preferences</div>
      <h1 className="m-h1">
        App <em>settings.</em>
      </h1>
      <p className="m-lede">Version, updates and the project link. Nothing on this phone is uploaded.</p>

      <div className="m-sec">
        <h2>Updates</h2>
        <span>GitHub releases</span>
      </div>
      <div className="m-card">
        <div className="m-kv">
          <Kv label="Installed version" value={`v${__APP_VERSION__}`} />
          <Kv label="Platform" value={live ? 'Android' : 'Browser preview'} />
        </div>
        {canCheck ? (
          <button type="button" className="m-btn primary" onClick={() => void checkUpdate()} disabled={busy}>
            {busy ? <Spinner /> : <Icon name="refresh" />} {busy ? 'Checking…' : 'Check for updates'}
          </button>
        ) : (
          <p className="m-flow-text" style={{ marginBottom: 0 }}>
            Open the Android app to check GitHub for a newer version.
          </p>
        )}
        {update && (
          <div style={{ marginTop: 12 }}>
            <Note tone={update.tone} icon={update.icon}>
              {update.text}
              {update.url && update.linkLabel && (
                <>
                  {' '}
                  <a href={update.url} target="_blank" rel="noreferrer" style={{ color: 'var(--gold-2)' }}>
                    {update.linkLabel}
                  </a>
                </>
              )}
            </Note>
          </div>
        )}
      </div>

      <div className="m-sec">
        <h2>About</h2>
        <span>{BRAND.team}</span>
      </div>
      <div className="m-card">
        <div className="m-kv">
          <Kv label="App" value={`${BRAND.name} · ${live ? 'Android capture app' : 'Browser simulator'}`} />
          <Kv label="Version" value={`v${__APP_VERSION__}`} />
          <Kv label="Developer" value={BRAND.creator} />
          <Kv label="Team" value={BRAND.team} />
        </div>
        <p className="m-flow-text" style={{ marginBottom: 10 }}>
          {CREDIT}.
        </p>
        <a className="m-repo-link" href={BRAND.repoUrl} target="_blank" rel="noreferrer">
          <Icon name="report" /> github.com/{BRAND.repo}
        </a>
        <div className="m-note" style={{ marginTop: 12 }}>
          <Icon name="info" />
          <div>Vincent Display does not upload anything. Reports, preferences and logs stay on this phone.</div>
        </div>
      </div>
    </div>
  );
}
