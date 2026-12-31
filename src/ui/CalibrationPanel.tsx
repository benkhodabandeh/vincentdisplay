import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildCalibratedProfile,
  calibratedBaseName,
  calibratedDescription,
  calibrationTargetChoices,
  correctionFor,
  CUBE_1D_SIZE,
  LUT_STACKING_WARNING,
  rampFileBytes,
  xyText,
  writeIccProfile,
  writeProfileCube,
  writeProfileCube1D,
  type CalibrationRecord,
  type ColorProfileResult,
} from '../core/profile';
import { Chip, Note, Spinner } from './common';
import { Icon } from './icons';
import { SamplePreview } from './SamplePreview';
import { downloadBytes, downloadText } from './util';

const CHANNEL_NAMES = ['R', 'G', 'B'] as const;

function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

type Outcome = { tone: 'ok' | 'bad'; lines: string[]; canRestore?: string };

const TARGET_CHOICES = calibrationTargetChoices();

/**
 * Corrected profile panel for a combined calibration: pick the output format
 * (sRGB gamma 2.2, DCI-P3 gamma 2.4, ...), preview, export the ICC / .cube,
 * or set the profile in Windows Color Management.
 */
export function CalibrationPanel({ record, notify }: { record: CalibrationRecord; notify: (msg: string, tone?: 'ok' | 'bad') => void }) {
  const bridge = typeof window !== 'undefined' ? window.vincent : undefined;
  const displayId = record.displayId ?? undefined;
  const [exportTargetId, setExportTargetId] = useState(record.targetId);
  useEffect(() => {
    setExportTargetId(record.targetId);
  }, [record.id, record.targetId]);

  const profile = useMemo(() => buildCalibratedProfile(record, exportTargetId), [record, exportTargetId]);
  const stats = useMemo(() => {
    if (!profile) return null;
    const channels = [0, 1, 2].map((ch) => ({
      mid: profile.channelMidGain[ch as 0 | 1 | 2],
      min: profile.channelMinGain[ch as 0 | 1 | 2],
      max: profile.channelMaxGain[ch as 0 | 1 | 2],
    }));
    return { mid: correctionFor(profile, 0.5) / 0.5, min: profile.maxCut, max: profile.maxBoost, channels };
  }, [profile]);

  const [status, setStatus] = useState<ColorProfileResult | null>(null);
  const [busy, setBusy] = useState<'' | 'set' | 'restore'>('');
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const refreshStatus = useCallback(async () => {
    if (!bridge?.colorStatus) return;
    try {
      setStatus(await bridge.colorStatus(displayId));
    } catch (e) {
      setStatus({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }, [bridge, displayId]);

  useEffect(() => {
    setOutcome(null);
    void refreshStatus();
  }, [refreshStatus]);

  if (!profile || !stats) {
    return (
      <section className="card panel">
        <div className="panel-head">
          <div>
            <h3>Corrected profile</h3>
            <p>This calibration has no tone data to build a profile from.</p>
          </div>
        </div>
      </section>
    );
  }

  const base = calibratedBaseName(profile);
  const created = new Date(profile.createdAt);
  const createdSafe = Number.isNaN(created.getTime()) ? new Date() : created;

  const setInWindows = async () => {
    if (!bridge?.colorSet) return;
    setBusy('set');
    setOutcome(null);
    try {
      const icc = writeIccProfile(profile, { description: calibratedDescription(profile, createdSafe), createdAt: createdSafe });
      const res = await bridge.colorSet({
        displayId,
        iccBase64: bytesToBase64(icc),
        profileName: `${base}.icc`,
        rampBase64: bytesToBase64(rampFileBytes(profile)),
      });
      const friendly = res.display?.friendly || 'this display';
      if (res.ok) {
        const lines: string[] = [];
        const name = res.defaultProfile || `${base}.icc`;
        lines.push(`${name} is now the default profile of ${friendly} (${res.scope === 'current-user' ? 'your Windows account' : 'all users'}).`);
        lines.push(
          res.rampVerified
            ? 'The corrected tone curve is loaded on the display now and confirmed by read-back.'
            : res.rampApplied
              ? 'Windows accepted the tone curve, but the read-back did not confirm it. The profile is set; Windows loads its curve at your next sign-in, after sleep, or when the display mode changes.'
              : 'Windows did not let the app load the tone curve now. The profile is set; Windows loads its curve at your next sign-in, after sleep, or when the display mode changes.',
        );
        const canRestore = res.defaultBefore && res.defaultBefore.toLowerCase() !== name.toLowerCase() ? res.defaultBefore : undefined;
        if (canRestore) lines.push(`Previous default profile: ${canRestore}.`);
        setOutcome({ tone: 'ok', lines, canRestore });
        notify(`${name} is set in Windows Color Management.`);
      } else {
        const lines = [res.error || 'Windows did not accept the profile.'];
        if (res.steps?.length) lines.push(...res.steps);
        setOutcome({ tone: 'bad', lines });
        notify(res.error || 'Windows Color Management did not accept the profile.', 'bad');
      }
      await refreshStatus();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setOutcome({ tone: 'bad', lines: [msg] });
      notify(`Windows Color Management failed: ${msg}`, 'bad');
    } finally {
      setBusy('');
    }
  };

  const restorePrevious = async () => {
    if (!bridge?.colorRestore || !outcome?.canRestore) return;
    setBusy('restore');
    try {
      const res = await bridge.colorRestore({ displayId, targetProfile: outcome.canRestore });
      if (res.ok) {
        setOutcome({ tone: 'ok', lines: [`${res.defaultProfile} is the default profile of ${res.display?.friendly || 'this display'} again.`] });
        notify(`${res.defaultProfile} is the default profile again.`);
      } else {
        setOutcome({ tone: 'bad', lines: [res.error || 'Windows did not restore the previous profile.', ...(res.steps || [])] });
        notify(res.error || 'Windows did not restore the previous profile.', 'bad');
      }
      await refreshStatus();
    } catch (e) {
      setOutcome({ tone: 'bad', lines: [e instanceof Error ? e.message : String(e)] });
    } finally {
      setBusy('');
    }
  };

  const exportIcc = () => {
    try {
      const icc = writeIccProfile(profile, { description: calibratedDescription(profile, createdSafe), createdAt: createdSafe });
      downloadBytes(`${base}.icc`, icc, 'application/octet-stream');
      notify(`${base}.icc exported to Downloads.`);
    } catch (err) {
      notify(`The ICC profile could not be exported: ${err instanceof Error ? err.message : String(err)}`, 'bad');
    }
  };

  const exportCube1D = () => {
    try {
      downloadText(`${base}-1d.cube`, writeProfileCube1D(profile), 'text/plain');
      notify(`${base}-1d.cube exported to Downloads.`);
    } catch (err) {
      notify(`The LUT could not be exported: ${err instanceof Error ? err.message : String(err)}`, 'bad');
    }
  };

  const exportCube3D = () => {
    try {
      downloadText(`${base}.cube`, writeProfileCube(profile), 'text/plain');
      notify(`${base}.cube exported to Downloads.`);
    } catch (err) {
      notify(`The LUT could not be exported: ${err instanceof Error ? err.message : String(err)}`, 'bad');
    }
  };

  const pct = (g: number) => `${g >= 1 ? '+' : ''}${Math.round((g - 1) * 100)}%`;
  const gainText = stats.channels.map((c, i) => `${CHANNEL_NAMES[i]} ×${c.mid.toFixed(2)}`).join(' · ');
  const wb = profile.whiteBalanceGains;

  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className="card panel">
        <div className="panel-head">
          <div>
            <h3>Corrected profile · target format</h3>
            <p>
              The calibration is measured once. Choose the output format here: the gray and channel tone curves and the white-point balance are rebuilt for this target without
              measuring again.
            </p>
          </div>
          <Chip tone="ok">Corrected</Chip>
        </div>

        <div className="choose-grid" style={{ marginBottom: 16 }}>
          {TARGET_CHOICES.map((t) => {
            const selected = t.id === exportTargetId;
            return (
              <button type="button" key={t.id} className={`choice ${selected ? 'selected' : ''}`} onClick={() => setExportTargetId(t.id)}>
                <div className="title">
                  <span>{t.name}</span>
                  <span className={`select-dot ${selected ? 'on' : ''}`} aria-hidden="true" />
                </div>
                <div className="desc">{t.curve}</div>
                <div className="desc" style={{ color: 'var(--text-3)' }}>
                  {t.description}
                </div>
              </button>
            );
          })}
        </div>

        <SamplePreview profile={profile} />

        <div className="profile-cols">
          <div className="kv" style={{ gridTemplateColumns: '1fr' }}>
            <div className="kv-row">
              <span className="k">Display / output format</span>
              <span className="v">
                {profile.displayName} · {profile.outputTargetName} ({profile.targetCurveLabel})
              </span>
            </div>
            <div className="kv-row">
              <span className="k">White balance gain</span>
              <span className="v mono">
                {profile.colourApplied
                  ? `R ×${wb[0].toFixed(3)} · G ×${wb[1].toFixed(3)} · B ×${wb[2].toFixed(3)}`
                  : 'No colour measurement: gains are 1 (tone only)'}
              </span>
            </div>
            <div className="kv-row">
              <span className="k">White point</span>
              <span className="v mono">
                {profile.measuredWhite ? `measured ${xyText(profile.measuredWhite)} → ` : ''}target {xyText(profile.targetWhite)}
              </span>
            </div>
            <div className="kv-row">
              <span className="k">Gray tone correction</span>
              <span className="v mono">
                mid-tones ×{stats.mid.toFixed(2)} ({pct(stats.mid)}) · range ×{stats.min.toFixed(2)} – ×{stats.max.toFixed(2)}
              </span>
            </div>
            <div className="kv-row">
              <span className="k">Channel correction</span>
              <span className="v mono">{profile.perChannel ? `${gainText} at mid-tones` : `All three channels share the gray curve shape (×${stats.mid.toFixed(2)} at mid-tones)`}</span>
            </div>
            <div className="kv-row">
              <span className="k">Tone curves</span>
              <span className="v">
                Black-subtracted measured response inverted to the {profile.outputTargetName} target curve ({profile.targetCurveLabel})
                {profile.perChannel ? ', with measured channel curves where additivity passed' : ', applied identically to all three channels'}
              </span>
            </div>
            {profile.channelFallbackReason && (
              <div className="kv-row">
                <span className="k">Per-channel fallback</span>
                <span className="v">{profile.channelFallbackReason}</span>
              </div>
            )}
            <div className="kv-row">
              <span className="k">Based on</span>
              <span className="v">{profile.colourApplied ? 'Tone diagnostic + camera colour estimate (Level B/C estimate).' : 'Tone diagnostic only (Level C).'}</span>
            </div>
            <div className="kv-row">
              <span className="k">Limits</span>
              <span className="v">
                Not certified. The tone curve and white-point balance are corrected. Colour primaries follow the output format; a camera estimate is not a colorimeter, so
                gamut and absolute colour are not certified.
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="card pad">
        <div className="panel-head">
          <div>
            <h3>Windows Color Management</h3>
            <p>Make this corrected profile the default profile of the display with one press, and load its tone curve.</p>
          </div>
          <Chip tone={status?.ok ? 'ok' : 'muted'}>{status?.ok ? 'Windows answered' : 'Not checked'}</Chip>
        </div>
        {bridge?.colorSet ? (
          <>
            <div className="kv" style={{ gridTemplateColumns: '1fr' }}>
              <div className="kv-row">
                <span className="k">Display</span>
                <span className="v">
                  {status?.ok && status.display?.friendly ? status.display.friendly : '—'}
                  {status?.ok && status.display?.width ? ` · ${status.display.width} × ${status.display.height}` : ''}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">Default profile now</span>
                <span className="v mono">{status?.ok ? status.defaultProfile || 'None' : status?.error || 'Not checked'}</span>
              </div>
              <div className="kv-row">
                <span className="k">Windows display calibration</span>
                <span className="v">
                  {status?.ok
                    ? String(status.calibrationManagement) === '1'
                      ? 'On. Windows loads the tone curve of the default profile itself.'
                      : 'Off. Windows does not load the tone curve of the default profile.'
                    : '—'}
                </span>
              </div>
            </div>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
              <button className="btn primary" onClick={() => void setInWindows()} disabled={busy !== ''}>
                {busy === 'set' ? <Spinner /> : <Icon name="check" />} Set in Windows Color Management
              </button>
              {outcome?.canRestore && (
                <button className="btn subtle" onClick={() => void restorePrevious()} disabled={busy !== ''}>
                  {busy === 'restore' ? <Spinner /> : <Icon name="revert" />} Restore {outcome.canRestore}
                </button>
              )}
            </div>
            {outcome && (
              <div style={{ marginTop: 14 }}>
                <Note tone={outcome.tone} icon={outcome.tone === 'ok' ? 'check' : 'alert'}>
                  {outcome.lines.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </Note>
              </div>
            )}
            <div style={{ marginTop: 14 }}>
              <Note tone="warn" icon="alert">
                The button copies the profile to the Windows color folder, associates it with the display and sets it as your default profile. The corrected tone and
                white-balance curves are stored inside the profile as calibration curves (vcgt). Then run <b>Verify current profile</b> in the Calibration page to check the
                result through the applied profile.
              </Note>
            </div>
          </>
        ) : (
          <Note icon="info">
            Open the desktop app to set the profile in Windows Color Management with one press. In the browser, export the ICC file and install it by hand.
          </Note>
        )}
      </section>

      <section className="card pad">
        <div className="panel-head">
          <div>
            <h3>Export</h3>
            <p>Files go to your Downloads folder.</p>
          </div>
        </div>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <button className="btn primary" onClick={exportIcc}>
            <Icon name="download" /> Export ICC profile (.icc)
          </button>
          <button className="btn subtle" onClick={exportCube1D}>
            <Icon name="download" /> Export 1D LUT (.cube {CUBE_1D_SIZE})
          </button>
          <button className="btn subtle" onClick={exportCube3D}>
            <Icon name="download" /> Export 3D LUT (.cube 33)
          </button>
        </div>
        <div className="kv" style={{ gridTemplateColumns: '1fr', marginTop: 14 }}>
          <div className="kv-row">
            <span className="k">ICC profile</span>
            <span className="v">
              Display profile (matrix/TRC v2) with the {profile.outputTargetName} primaries as colorants, the {profile.targetCurveLabel} tone curve as TRC, and the active
              corrected curves (vcgt: tone + white-point balance) as calibration curves. For Windows Color Management, ColorSync on macOS and colord on Linux.
            </span>
          </div>
          <div className="kv-row">
            <span className="k">.cube LUTs</span>
            <span className="v">
              The same corrected curves as a 1D .cube and as a 33³ 3D .cube for apps that load LUTs (video players, grading and game post-processing tools).
            </span>
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <Note tone="warn" icon="alert">
            {LUT_STACKING_WARNING}
          </Note>
        </div>
      </section>
    </div>
  );
}
