import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildLevelCProfile,
  correctionFor,
  CUBE_1D_SIZE,
  LUT_STACKING_WARNING,
  profileBaseName,
  profileDescription,
  PROFILE_LIMITS_TEXT,
  rampFileBytes,
  writeIccProfile,
  writeProfileCube1D,
  type ColorProfileResult,
  type LevelCProfile,
} from '../core/profile';
import type { SessionResult } from '../core/session';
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

/**
 * Level C profile panel: sample preview, honest limits, per-channel stats,
 * export (ICC + .cube), a one-press "Set in Windows Color Management" button
 * (desktop app only) and manual install steps as a fallback.
 */
export function ProfilePanel({ result, notify }: { result: SessionResult; notify: (msg: string, tone?: 'ok' | 'bad') => void }) {
  const bridge = typeof window !== 'undefined' ? window.vincent : undefined;
  // Live sessions know the real display ID. Simulated sessions use the primary display.
  const displayId = result.live ? result.display.id : undefined;

  const profile = useMemo(() => buildLevelCProfile(result), [result]);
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

  const base = profile ? profileBaseName(profile) : '';
  const created = profile ? new Date(profile.createdAt) : new Date();
  const createdSafe = Number.isNaN(created.getTime()) ? new Date() : created;

  const setInWindows = async () => {
    if (!bridge?.colorSet || !profile) return;
    setBusy('set');
    setOutcome(null);
    try {
      const icc = writeIccProfile(profile, { description: profileDescription(profile, createdSafe), createdAt: createdSafe });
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
            ? 'The tone curve is loaded on the display now and confirmed by read-back.'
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

  if (!profile || !stats) {
    return (
      <section className="card panel">
        <div className="panel-head">
          <div>
            <h3>Calibration profile</h3>
            <p>This report has no Level C tone data to build a profile from.</p>
          </div>
        </div>
      </section>
    );
  }

  const exportIcc = () => {
    try {
      const icc = writeIccProfile(profile, { description: profileDescription(profile, createdSafe), createdAt: createdSafe });
      downloadBytes(`${base}.icc`, icc, 'application/octet-stream');
      notify(`${base}.icc exported to Downloads.`);
    } catch (err) {
      notify(`The ICC profile could not be exported: ${err instanceof Error ? err.message : String(err)}`, 'bad');
    }
  };

  const exportCube = () => {
    try {
      downloadText(`${base}.cube`, writeProfileCube1D(profile), 'text/plain');
      notify(`${base}.cube exported to Downloads.`);
    } catch (err) {
      notify(`The LUT could not be exported: ${err instanceof Error ? err.message : String(err)}`, 'bad');
    }
  };

  const pct = (g: number) => `${g >= 1 ? '+' : ''}${Math.round((g - 1) * 100)}%`;
  const channelName = (c: 'r' | 'g' | 'b') => ({ r: 'red', g: 'green', b: 'blue' })[c];
  const channelToneText = (p: LevelCProfile) => {
    if (p.usedChannels.length === 3) {
      return 'Measured from the red, green and blue ramps; all three channels use their own measured curve.';
    }
    if (p.usedChannels.length > 0) {
      const rest = (['r', 'g', 'b'] as const).filter((c) => !p.usedChannels.includes(c));
      return `Measured curve used for ${p.usedChannels.map(channelName).join(' and ')}; ${rest.map(channelName).join(' and ')} ${
        rest.length === 1 ? 'uses' : 'use'
      } the gray curve.`;
    }
    if (p.measuredChannels.length === 0) return 'Not measured in this session. All channels use the gray curve.';
    return 'Per-channel ramps were measured, but all channels use the gray curve instead of per-channel curves (reason below).';
  };
  const channelGainText = stats.channels
    .map((c, i) => `${CHANNEL_NAMES[i]} ×${c.mid.toFixed(2)}`)
    .join(' · ');

  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className="card panel">
        <div className="panel-head">
          <div>
            <h3>Calibration profile · tone and channel balance</h3>
            <p>
              Compare the sample picture, then export the profile or set it in Windows Color Management. The correction is built from the measured black-subtracted gray
              ramp. Per-channel curves from the red, green and blue ramps are used only when the full-drive additivity check passes; otherwise all three channels use the gray
              curve.
            </p>
          </div>
          <Chip tone="violet">Level C · tone + balance</Chip>
        </div>

        <SamplePreview profile={profile} />

        <div className="profile-cols">
          <div className="kv" style={{ gridTemplateColumns: '1fr' }}>
            <div className="kv-row">
              <span className="k">Display / target</span>
              <span className="v">
                {profile.displayName} · {profile.targetName}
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
              <span className="v mono">
                {profile.perChannel
                  ? `${channelGainText} at mid-tones`
                  : `All three channels use the gray curve (×${stats.mid.toFixed(2)} at mid-tones)`}
              </span>
            </div>
            <div className="kv-row">
              <span className="k">Tone curves</span>
              <span className="v">
                Black-subtracted gray response against the {profile.targetName} target curve
                {profile.perChannel ? ', plus measured channel responses where the additivity check allows' : ', applied identically to all three channels'}
              </span>
            </div>
            <div className="kv-row">
              <span className="k">Channel tone</span>
              <span className="v">{channelToneText(profile)}</span>
            </div>
            {profile.channelFallbackReason && (
              <div className="kv-row">
                <span className="k">Per-channel fallback</span>
                <span className="v">{profile.channelFallbackReason}</span>
              </div>
            )}
            <div className="kv-row">
              <span className="k">Assumed, not measured</span>
              <span className="v">Primaries and white point of {profile.targetName}. Grays track the native white of the display.</span>
            </div>
            <div className="kv-row">
              <span className="k">Not corrected at Level C</span>
              <span className="v">White point shift from native white, gamut and absolute colour. A phone camera has no colour calibration.</span>
            </div>
            <div className="kv-row">
              <span className="k">Claims</span>
              <span className="v">Not certified. No ΔE, no cd/m², no gamut, no white point.</span>
            </div>
          </div>
        </div>

        <div style={{ marginTop: 16 }}>
          <Note tone="warn" icon="alert">
            {PROFILE_LIMITS_TEXT}
          </Note>
        </div>
      </section>

      <section className="card pad">
        <div className="panel-head">
          <div>
            <h3>Windows Color Management</h3>
            <p>Make this profile the default profile of the display in Windows with one press. No manual steps in colorcpl.</p>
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
                <span className="k">Profile list</span>
                <span className="v">
                  {status?.ok
                    ? status.perUserBefore
                      ? 'Your Windows account (per-user list for this display)'
                      : 'System-wide list for this display'
                    : '—'}
                </span>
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
              <button className="btn primary" onClick={setInWindows} disabled={busy !== ''}>
                {busy === 'set' ? <Spinner /> : <Icon name="check" />} Set in Windows Color Management
              </button>
              {outcome?.canRestore && (
                <button className="btn subtle" onClick={restorePrevious} disabled={busy !== ''}>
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
                The button copies the profile to the Windows color folder, associates it with the display, sets it as your default profile, loads its correction curve now and
                checks the curve by read-back. The curves (per-channel only when the additivity check passed, otherwise the gray curve on all three channels) are stored inside
                the profile as standard calibration curves (vcgt). It does not make the display colour-accurate: absolute colour is not measured. On a simulated session the
                button targets the primary display.
              </Note>
            </div>
          </>
        ) : (
          <Note icon="info">
            Open the desktop app to set the profile in Windows Color Management with one press. In the browser, export the ICC file and follow the manual steps below.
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
          <button className="btn subtle" onClick={exportCube}>
            <Icon name="download" /> Export 1D LUT (.cube {CUBE_1D_SIZE})
          </button>
        </div>
        <div className="kv" style={{ gridTemplateColumns: '1fr', marginTop: 14 }}>
          <div className="kv-row">
            <span className="k">ICC profile</span>
            <span className="v">
              Display profile (matrix/TRC v2) with assumed sRGB colorants (not measured) and the {profile.targetName} tone curve, plus the active correction curves as calibration
              curves (vcgt: per-channel only when the additivity check passed, otherwise the gray curve on all three channels). For Windows Color Management, ColorSync on macOS
              and colord on Linux.
            </span>
          </div>
          <div className="kv-row">
            <span className="k">1D LUT</span>
            <span className="v">
              The same active tone correction as a {CUBE_1D_SIZE}-entry 1D <span className="mono">.cube</span> LUT (R, G and B output per input level) for apps that load .cube
              LUTs (video players, grading and game post-processing tools).
            </span>
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <Note tone="warn" icon="alert">
            {LUT_STACKING_WARNING}
          </Note>
        </div>
      </section>

      <section className="card pad">
        <div className="panel-head">
          <div>
            <h3>How to install by hand (Windows Color Management)</h3>
            <p>Use this when you prefer the Windows Color Management panel, or when the button is not available.</p>
          </div>
        </div>
        <ol className="profile-steps">
          <li>
            Open the exported <span className="mono">.icc</span> file from Downloads. If Windows does not offer “Install profile”, press <b>Win+R</b>, type{' '}
            <span className="mono">colorcpl</span> and press Enter.
          </li>
          <li>
            In <b>colorcpl</b>, open <b>Devices</b> and select this display: <b>{profile.displayName}</b>.
          </li>
          <li>
            Tick <b>Use my settings for this device</b>, press <b>Add…</b>, choose the Vincent profile ({base}.icc) and press <b>OK</b>.
          </li>
          <li>
            Select the Vincent profile and press <b>Set as Default Profile</b>, then press <b>Close</b>. Restart apps that manage color (photo and video editors,
            browsers).
          </li>
          <li>
            Tone curve: the correction curves are stored as a standard vcgt tag inside the ICC profile. Pressing <b>Set in Windows Color Management</b> loads them immediately;
            after a by-hand install, sign out and back in (or press <b>Set in Windows Color Management</b> once) so the curve is applied. Keep <b>Use Windows display
            calibration</b> on so Windows loads it again at sign-in. If it still does not load after sign-in, use a profile loader that reads vcgt, for example the DisplayCAL
            profile loader.
          </li>
        </ol>
        <div className="divider" />
        <div className="kv" style={{ gridTemplateColumns: '1fr' }}>
          <div className="kv-row">
            <span className="k">macOS</span>
            <span className="v">
              Open the .icc with ColorSync Utility → Devices → your display → Current Profile → Open… . macOS does not load vcgt curves; use the .cube LUT in an app
              that supports LUTs.
            </span>
          </div>
          <div className="kv-row">
            <span className="k">Linux</span>
            <span className="v">Copy the .icc to ~/.local/share/icc/ and select it in the display color settings (colord). colord also applies the vcgt curve.</span>
          </div>
          <div className="kv-row">
            <span className="k">Apps with LUT support</span>
            <span className="v">
              Load the .cube directly. It corrects tone and channel balance, like the ICC calibration curve. Do not combine it with the ICC vcgt or Windows display calibration.
            </span>
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <Note icon="info">
            To check the result, apply the profile, then run a new live session. Without an anchor the second session shows consistency, not absolute accuracy.
          </Note>
        </div>
      </section>
    </div>
  );
}
