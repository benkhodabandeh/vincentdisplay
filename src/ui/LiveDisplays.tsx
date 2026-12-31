import { useCallback, useEffect, useState } from 'react';
import type { LinkStatus, LiveDisplay } from '../core/live';
import { Chip, Note, SectionTitle } from './common';
import { Icon } from './icons';

/** Displays page for the live desktop app: real monitors and the real phone. */
export function LiveDisplays({ onPickDisplay }: { onPickDisplay: (id: number) => void }) {
  const api = window.vincent;
  const [displays, setDisplays] = useState<LiveDisplay[]>([]);
  const [link, setLink] = useState<LinkStatus | null>(null);
  const [logPath, setLogPath] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!api) return;
    try {
      setDisplays(await api.getDisplays());
      setLink(await api.linkStatus());
      setLogPath(await api.getLogPath());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => {
      void api?.linkStatus().then(setLink).catch(() => {});
    }, 2000);
    return () => window.clearInterval(t);
  }, [api, load]);

  const hello = link?.hello ?? null;
  const caps = hello?.capabilities ?? {};
  const connected = Boolean(link?.connected && hello);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Hardware</div>
          <h1 className="display">
            Displays & <em>phone.</em>
          </h1>
        </div>
        <Chip tone="ok">Live hardware</Chip>
      </div>

      {error && (
        <Note tone="bad" icon="alert">
          {error}
        </Note>
      )}

      <SectionTitle title="Displays on this PC" hint="Patches open full screen on the display you pick" />
      <section className="grid-2">
        {displays.map((d) => (
          <div key={d.id} className="card display-card">
            <div className="display-card-head">
              <div>
                <h3>{d.label}</h3>
                <div className="sub">Detected by Windows · display ID {d.id}</div>
              </div>
              <Chip tone={d.primary ? 'gold' : 'muted'}>{d.primary ? 'Primary' : 'Secondary'}</Chip>
            </div>
            <div>
              <div className="spec-pair">
                <span className="k">Resolution</span>
                <span className="v">
                  {d.width} × {d.height} px
                </span>
              </div>
              <div className="spec-pair">
                <span className="k">Refresh rate</span>
                <span className="v">{d.refreshRate || '—'} Hz</span>
              </div>
              <div className="spec-pair">
                <span className="k">Desktop color depth</span>
                <span className="v">{d.colorDepth || '—'}-bit</span>
              </div>
              <div className="spec-pair">
                <span className="k">Scale</span>
                <span className="v">{Math.round(d.scaleFactor * 100)}%</span>
              </div>
            </div>
            <div className="row between">
              <span style={{ fontSize: 12, color: 'var(--text-3)' }}>SDR diagnostic patches (Level C)</span>
              <button className="btn subtle sm" onClick={() => onPickDisplay(d.id)}>
                Run a live session <Icon name="arrowRight" />
              </button>
            </div>
          </div>
        ))}
      </section>

      <SectionTitle title="Measurement phone" hint="RAW_SENSOR · manual settings locked · Wi-Fi link" />
      <section className="card pad">
        <div className="panel-head">
          <div>
            <h3>{connected ? hello?.device ?? 'Phone' : 'No phone connected'}</h3>
            <p>
              {connected
                ? `${link?.host ? `Phone address ${link.host} · ` : ''}Android SDK ${hello?.sdk ?? '—'} · bridge v${hello?.bridgeVersion ?? '—'} · port ${link?.port ?? 8787}`
                : 'Keep the phone and this PC on the same Wi-Fi network (or the phone hotspot), keep the Vincent app open, then press "Find my phone" on the Home or calibration page.'}
            </p>
          </div>
          <Chip tone={connected ? 'ok' : 'muted'} pulse={connected}>
            {connected ? 'Connected' : 'Not connected'}
          </Chip>
        </div>

        {connected && hello && (
          <div className="kv" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
            <div>
              <div className="kv-row">
                <span className="k">Camera</span>
                <span className="v mono">
                  {caps.cameraId ?? '—'} · back · {caps.hardwareLevel ?? 'UNKNOWN'}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">RAW support</span>
                <span className="v" style={{ color: caps.rawSupported ? 'var(--ok)' : 'var(--bad)' }}>
                  {caps.rawSupported ? `RAW_SENSOR · ${caps.cfa ?? '?'}` : 'Not available'}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">Manual control</span>
                <span className="v" style={{ color: caps.manualSensor ? 'var(--ok)' : 'var(--bad)' }}>
                  {caps.manualSensor ? 'MANUAL_SENSOR' : 'Missing'}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">Lens</span>
                <span className="v mono">{caps.lens ?? '—'}</span>
              </div>
            </div>
            <div>
              <div className="kv-row">
                <span className="k">RAW sizes</span>
                <span className="v mono">{(caps.rawSizes ?? []).join(' · ') || '—'}</span>
              </div>
              <div className="kv-row">
                <span className="k">ISO range</span>
                <span className="v mono">{caps.isoRange ? `${caps.isoRange[0]}–${caps.isoRange[1]}` : '—'}</span>
              </div>
              <div className="kv-row">
                <span className="k">Exposure range</span>
                <span className="v mono">
                  {caps.exposureRangeMs ? `${caps.exposureRangeMs[0].toFixed(2)}–${caps.exposureRangeMs[1].toFixed(0)} ms` : '—'}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">OS build</span>
                <span className="v mono">{caps.osBuild ?? '—'}</span>
              </div>
            </div>
          </div>
        )}

        {connected && !(caps.rawSupported && caps.manualSensor) && (
          <Note tone="bad" icon="alert">
            This phone camera does not offer RAW_SENSOR and MANUAL_SENSOR. It cannot take meter readings.
          </Note>
        )}

        <div className="divider" />
        <div className="row between" style={{ gap: 12, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, color: 'var(--text-3)', wordBreak: 'break-all' }}>App log: {logPath || '—'}</span>
          <button className="btn subtle sm" onClick={() => void api?.showLog()}>
            <Icon name="report" /> Show log file
          </button>
        </div>
      </section>

      <SectionTitle title="Capabilities" hint="What this build does and does not do" />
      <section className="card pad">
        <Note icon="info">
          <b>In this build:</b> Level C tone diagnostics, and a Level B colour estimate that fits the phone camera to the panel’s factory ICC/EDID profile and
          checks held-out patches. Level B is an estimate, not a colorimeter measurement.{' '}
          <b>Not in this build:</b> Level A (needs a reference instrument), HDR10 / HLG targets, and anchored calibration profiles from a live session. Level C
          can export a profile built from the measured tone curves (tone, and channel balance only when additivity passes), and set it in Windows Color
          Management only when you press the button in the profile panel.
        </Note>
      </section>
    </div>
  );
}
