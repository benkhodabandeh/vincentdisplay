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
  targetCurveLabel,
  xyText,
  writeIccProfile,
  writeProfileCube,
  writeProfileCube1D,
  type CalibrationRecord,
  type ColorProfileResult,
} from '../core/profile';
import { Chip, Note, Spinner } from './common';
import { ColourReportView } from './ColourReportView';
import { Icon, type IconName } from './icons';
import { SamplePreview } from './SamplePreview';
import { DismissibleTip } from './Tips';
import type { Prefs } from './store';
import { downloadBytes, downloadText } from './util';

const CHANNEL_NAMES = ['R', 'G', 'B'] as const;

function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

type Phase = 'result' | 'format' | 'apply' | 'check';
type Outcome = { tone: 'ok' | 'bad'; lines: string[]; canRestore?: string; rampVerified?: boolean; name?: string };
type ChipTone = 'muted' | 'warn' | 'ok';

const RESULT_STEPS: Array<{ id: Phase; label: string }> = [
  { id: 'result', label: 'Result' },
  { id: 'format', label: 'Format' },
  { id: 'apply', label: 'Apply' },
  { id: 'check', label: 'Check' },
];

const NEXT_LABEL: Record<Exclude<Phase, 'check'>, string> = {
  result: 'Choose the look',
  format: 'Set it in Windows',
  apply: 'Check the result',
};

const RESULT_TIPS: Record<Phase, { icon: IconName; title: string; body: string }> = {
  result: {
    icon: 'info',
    title: 'What these numbers mean',
    body: 'They compare your screen with the target before correction. They are camera estimates from the phone, not a lab-certified measurement.',
  },
  format: {
    icon: 'sparkle',
    title: 'Pick the format you use',
    body: 'sRGB is the usual choice for Windows apps and games. The preview shows the difference; you can switch format later without measuring again.',
  },
  apply: {
    icon: 'check',
    title: 'One press, then it is on',
    body: 'Set in Windows Color Management installs the profile for this display and loads the correction now. The message under the button says whether it is active now or loads at sign-in.',
  },
  check: {
    icon: 'shield',
    title: 'Did it help?',
    body: 'Verify measures the screen again with the profile on. If the gamma, tone and white point are close to the target, the correction is working.',
  },
};

const TARGET_CHOICES = calibrationTargetChoices();

/**
 * Guided calibration result: one step per decision. 1) what was measured,
 * 2) which output format to correct for, 3) turn the correction on in Windows,
 * 4) verify the display through the applied profile.
 */
export function CalibrationPanel({
  record,
  phoneName,
  anchorChip,
  prefs,
  onPrefs,
  notify,
  canVerify,
  verifyHint,
  onVerifyNow,
  onOpenSetup,
  onNewCalibration,
  rampNote,
}: {
  record: CalibrationRecord;
  phoneName?: string;
  anchorChip?: { label: string; tone: ChipTone };
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  notify: (msg: string, tone?: 'ok' | 'bad') => void;
  canVerify: boolean;
  verifyHint?: string;
  onVerifyNow: () => void;
  onOpenSetup: () => void;
  onNewCalibration: () => void;
  rampNote?: string | null;
}) {
  const bridge = typeof window !== 'undefined' ? window.vincent : undefined;
  const displayId = record.displayId ?? undefined;
  const [phase, setPhase] = useState<Phase>('result');
  const [exportTargetId, setExportTargetId] = useState(record.targetId);
  useEffect(() => {
    setExportTargetId(record.targetId);
    setPhase('result');
  }, [record.id, record.targetId]);

  useEffect(() => {
    document.getElementById('vd-content')?.scrollTo({ top: 0 });
  }, [phase]);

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

  // A message about the previously applied format must not spill over when the
  // user switches output formats and builds a different profile.
  useEffect(() => {
    setOutcome(null);
  }, [exportTargetId]);

  if (!profile || !stats) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Calibration · tone + colour</div>
            <h1 className="display">
              Calibration <em>saved.</em>
            </h1>
          </div>
        </div>
        <section className="card pad">
          <div className="panel-head">
            <div>
              <h3>Corrected profile</h3>
              <p>This calibration has no tone data to build a profile from.</p>
            </div>
          </div>
          <div className="row" style={{ gap: 10, marginTop: 14 }}>
            <button type="button" className="btn primary" onClick={onNewCalibration}>
              <Icon name="plus" /> New calibration
            </button>
          </div>
        </section>
      </div>
    );
  }

  const base = calibratedBaseName(profile);
  const created = new Date(profile.createdAt);
  const createdSafe = Number.isNaN(created.getTime()) ? new Date() : created;
  const fileName = `${base}.icc`;
  const isThisDefault = Boolean(status?.ok && status.defaultProfile && status.defaultProfile.toLowerCase() === fileName.toLowerCase());
  const appliedOutcome =
    outcome?.tone === 'ok' && outcome.name && outcome.name.toLowerCase() === fileName.toLowerCase() ? outcome : null;
  const appliedNow = isThisDefault || Boolean(appliedOutcome);

  let windowsState = 'Not set yet';
  let windowsDetail = status?.ok ? status.defaultProfile || 'No default profile' : 'Not checked';
  if (appliedOutcome) {
    windowsState = appliedOutcome.rampVerified ? 'On now' : 'Loads at sign-in';
    windowsDetail = appliedOutcome.name || fileName;
  } else if (isThisDefault) {
    windowsState = 'Active';
    windowsDetail = status?.defaultProfile || fileName;
  }

  const setInWindows = async () => {
    if (!bridge?.colorSet) return;
    setBusy('set');
    setOutcome(null);
    try {
      const icc = writeIccProfile(profile, { description: calibratedDescription(profile, createdSafe), createdAt: createdSafe });
      const res = await bridge.colorSet({
        displayId,
        iccBase64: bytesToBase64(icc),
        profileName: fileName,
        rampBase64: bytesToBase64(rampFileBytes(profile)),
      });
      const friendly = res.display?.friendly || 'this display';
      if (res.ok) {
        const lines: string[] = [];
        const name = res.defaultProfile || fileName;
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
        setOutcome({ tone: 'ok', lines, canRestore, rampVerified: Boolean(res.rampVerified), name });
        notify(`${name} is set in Windows Color Management.`, 'ok');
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
      downloadBytes(fileName, icc, 'application/octet-stream');
      notify(`${fileName} exported to Downloads.`);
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

  const idx = RESULT_STEPS.findIndex((s) => s.id === phase);
  const goPhase = (next: Phase) => setPhase(next);

  const pct = (g: number) => `${g >= 1 ? '+' : ''}${Math.round((g - 1) * 100)}%`;
  const gainText = stats.channels.map((c, i) => `${CHANNEL_NAMES[i]} ×${c.mid.toFixed(2)}`).join(' · ');
  const wb = profile.whiteBalanceGains;
  const diag = record.tone.diagnostic;

  const manualSteps = (
    <details className="disclosure-inline">
      <summary>Install or check it by hand in Windows Color Management</summary>
      <ol>
        <li>
          Open the exported <span className="mono">.icc</span> file from Downloads, or press <b>Win+R</b>, type <span className="mono">colorcpl</span> and press Enter.
        </li>
        <li>
          In <b>Devices</b>, select <b>{profile.displayName}</b>. Tick <b>Use my settings for this device</b>.
        </li>
        <li>
          Press <b>Add…</b>, choose <b>{fileName}</b>, press <b>OK</b>, then select it and press <b>Set as Default Profile</b>.
        </li>
        <li>
          Keep <b>Use Windows display calibration</b> on so Windows loads the profile’s correction curve (vcgt). Restart colour-managed apps such as photo and video editors.
        </li>
      </ol>
    </details>
  );

  const exportButtons = (
    <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
      <button type="button" className="btn primary" onClick={exportIcc}>
        <Icon name="download" /> Export ICC profile (.icc)
      </button>
      <button type="button" className="btn subtle" onClick={exportCube1D}>
        <Icon name="download" /> Export 1D LUT (.cube {CUBE_1D_SIZE})
      </button>
      <button type="button" className="btn subtle" onClick={exportCube3D}>
        <Icon name="download" /> Export 3D LUT (.cube 33)
      </button>
    </div>
  );

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Calibration · tone + colour</div>
          <h1 className="display">
            Calibration <em>saved.</em>
          </h1>
          <p className="lede">
            {record.displayName} · measured with {phoneName ?? 'the phone'}
            {profile.outputTargetName ? ` · ${profile.outputTargetName}` : ''}
          </p>
          <div className="pill-row" style={{ marginTop: 12 }}>
            <Chip tone="info">Tone + colour</Chip>
            {anchorChip && <Chip tone={anchorChip.tone}>{anchorChip.label}</Chip>}
            <Chip tone={record.colour?.trusted ? 'ok' : 'warn'}>
              {record.colour ? (record.colour.trusted ? 'Colour validated' : 'Colour not validated') : 'Tone only'}
            </Chip>
          </div>
        </div>
        <div className="steps result-steps" role="tablist" aria-label="Result steps">
          {RESULT_STEPS.map((s, i) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={phase === s.id}
              className={`step-pill ${i === idx ? 'active' : i < idx ? 'done' : ''}`}
              onClick={() => goPhase(s.id)}
            >
              <span className="n">{i < idx ? <Icon name="check" width={10} height={10} strokeWidth={2.6} /> : i + 1}</span>
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="wizard-grid">
        <div className="wizard-main">
          {phase === 'result' && (
            <section className="card pad">
              <div className="panel-head">
                <div>
                  <div className="overline">Step 1 of 4</div>
                  <h3>What was measured</h3>
                  <p>A quick look at how {record.displayName} performed against the target before any correction.</p>
                </div>
                <Chip tone="ok">Saved</Chip>
              </div>
              {diag ? (
                <div className="grid-2 result-metrics">
                  <div className="metric-tile">
                    <div className="k">Measured gamma</div>
                    <div className="v">{diag.measuredGamma.toFixed(2)}</div>
                    <div className="delta">target {targetCurveLabel(record.tone.target as { curve: 'srgb' | 'gamma' | 'bt1886'; gamma: number })}</div>
                  </div>
                  <div className="metric-tile">
                    <div className="k">Tone deviation</div>
                    <div className="v">{diag.maxDevPct.toFixed(1)}%</div>
                    <div className="delta">largest deviation from the target curve</div>
                  </div>
                  <div className="metric-tile">
                    <div className="k">White point · measured xy</div>
                    <div className="v small">{record.colour ? xyText(record.colour.white.xy) : '—'}</div>
                    <div className="delta">{record.colour ? `CCT ${record.colour.white.cct.toFixed(0)} K` : 'not measured'}</div>
                  </div>
                  <div className="metric-tile">
                    <div className="k">Channel balance · 50%</div>
                    <div className="v small">
                      {(diag.channelBalance.rg * 100).toFixed(1)} / {(diag.channelBalance.bg * 100).toFixed(1)}
                    </div>
                    <div className="delta">R/G · B/G</div>
                  </div>
                </div>
              ) : (
                <Note icon="info">This calibration measured tone only. Pick a format next to build the corrected profile.</Note>
              )}
              <div style={{ marginTop: 16 }}>
                <Note icon="info">
                  Next, choose what the screen should match and switch the correction on in Windows. You can change the output format later without measuring again.
                </Note>
              </div>
              {rampNote && (
                <div style={{ marginTop: 12 }}>
                  <Note tone="warn" icon="alert">
                    {rampNote}
                  </Note>
                </div>
              )}
            </section>
          )}

          {phase === 'format' && (
            <section className="card pad">
              <div className="panel-head">
                <div>
                  <div className="overline">Step 2 of 4</div>
                  <h3>Choose the look</h3>
                  <p>The calibration is measured once. Pick what the screen should match; the correction is rebuilt for this format without measuring again.</p>
                </div>
                <Chip tone="ok">Corrected</Chip>
              </div>

              <div className="choose-grid">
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

              <div style={{ marginTop: 16 }}>
                <SamplePreview profile={profile} />
              </div>

              <div className="kv" style={{ gridTemplateColumns: '1fr', marginTop: 16 }}>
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
                  <span className="k">Gray tone correction</span>
                  <span className="v mono">
                    mid-tones ×{stats.mid.toFixed(2)} ({pct(stats.mid)}) · range ×{stats.min.toFixed(2)} – ×{stats.max.toFixed(2)}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="k">Channel correction</span>
                  <span className="v mono">
                    {profile.perChannel ? `${gainText} at mid-tones` : `All three channels share the gray curve shape (×${stats.mid.toFixed(2)} at mid-tones)`}
                  </span>
                </div>
              </div>

              <details className="disclosure-inline">
                <summary>Technical profile details</summary>
                <div className="kv" style={{ gridTemplateColumns: '1fr', marginTop: 10 }}>
                  <div className="kv-row">
                    <span className="k">White point</span>
                    <span className="v mono">
                      {profile.measuredWhite ? `measured ${xyText(profile.measuredWhite)} → ` : ''}target {xyText(profile.targetWhite)}
                    </span>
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
                    <span className="v">
                      {profile.colourApplied ? 'Tone diagnostic + camera colour estimate (Level B/C estimate).' : 'Tone diagnostic only (Level C).'}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Limits</span>
                    <span className="v">
                      Not certified. The tone curve and white-point balance are corrected. Colour primaries follow the output format; a camera estimate is not a colorimeter,
                      so gamut and absolute colour are not certified.
                    </span>
                  </div>
                </div>
              </details>
            </section>
          )}

          {phase === 'apply' && (
            <section className="card pad">
              <div className="panel-head">
                <div>
                  <div className="overline">Step 3 of 4</div>
                  <h3>Turn on the correction</h3>
                  <p>Save this corrected profile in Windows and make it the default for {record.displayName}.</p>
                </div>
                <Chip tone={status?.ok ? 'ok' : 'muted'}>{status?.ok ? 'Windows answered' : 'Not checked'}</Chip>
              </div>

              {bridge?.colorSet ? (
                <>
                  <div className="apply-facts">
                    <div className="apply-fact">
                      <span className="k">Display</span>
                      <span className="v">
                        {status?.ok && status.display?.friendly ? status.display.friendly : record.displayName}
                        {status?.ok && status.display?.width ? ` · ${status.display.width} × ${status.display.height}` : ''}
                      </span>
                    </div>
                    <div className="apply-fact">
                      <span className="k">Default profile now</span>
                      <span className="v mono">{status?.ok ? status.defaultProfile || 'None' : status?.error || 'Not checked'}</span>
                    </div>
                    <div className="apply-fact">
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
                  <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
                    <button type="button" className="btn primary lg" onClick={() => void setInWindows()} disabled={busy !== ''}>
                      {busy === 'set' ? <Spinner /> : <Icon name="check" />} Set in Windows Color Management
                    </button>
                    {outcome?.canRestore && (
                      <button type="button" className="btn subtle" onClick={() => void restorePrevious()} disabled={busy !== ''}>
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
                  {!outcome && isThisDefault && (
                    <div style={{ marginTop: 14 }}>
                      <Note tone="ok" icon="check">
                        This profile is already the default for {status?.display?.friendly || record.displayName}. Press the button again to reinstall it or reload its
                        tone curve.
                      </Note>
                    </div>
                  )}
                  <p className="step-note">
                    The button copies the profile to the Windows colour folder, makes it the default for this display, loads the correction curve now and checks it by
                    read-back. The profile stores the correction as standard calibration curves (vcgt). Keep <b>Use Windows display calibration</b> on so Windows loads it
                    again at sign-in.
                  </p>
                  {manualSteps}
                  <details className="disclosure-inline">
                    <summary>Export this profile for other apps or computers</summary>
                    <div style={{ marginTop: 10 }}>{exportButtons}</div>
                    <p>
                      The ICC profile (matrix/TRC v2) carries the {profile.outputTargetName} primaries, the {profile.targetCurveLabel} tone curve and the corrected curves
                      (vcgt). The .cube LUTs carry the same tone and channel correction for apps that load LUTs.
                    </p>
                    <div style={{ marginTop: 10 }}>
                      <Note tone="warn" icon="alert">
                        {LUT_STACKING_WARNING}
                      </Note>
                    </div>
                  </details>
                </>
              ) : (
                <>
                  <Note icon="info">
                    Open the desktop app to set the profile in Windows Color Management with one press. In this browser preview, export the ICC file and install it by
                    hand.
                  </Note>
                  <div style={{ marginTop: 14 }}>{exportButtons}</div>
                  {manualSteps}
                  <div style={{ marginTop: 14 }}>
                    <Note tone="warn" icon="alert">
                      {LUT_STACKING_WARNING}
                    </Note>
                  </div>
                </>
              )}
            </section>
          )}

          {phase === 'check' && (
            <section className="card pad">
              <div className="panel-head">
                <div>
                  <div className="overline">Step 4 of 4</div>
                  <h3>Check the correction</h3>
                  <p>Verify measures the screen again with the profile that is active in Windows now, so you can see whether it moved closer to the target.</p>
                </div>
                <Chip tone={appliedNow ? 'ok' : 'muted'}>
                  {appliedNow ? (appliedOutcome && !appliedOutcome.rampVerified ? 'Set · loads at sign-in' : 'Profile active') : 'Not applied yet'}
                </Chip>
              </div>

              {appliedNow ? (
                <Note tone="ok" icon="check">
                  {appliedOutcome?.rampVerified || (isThisDefault && String(status?.calibrationManagement) === '1')
                    ? 'The profile is the Windows default for this display and its correction is loaded now.'
                    : 'The profile is set as the Windows default for this display.'}{' '}
                  Run verification to measure the screen through it.
                </Note>
              ) : (
                <Note tone="warn" icon="alert">
                  This profile is not the Windows default for {record.displayName} yet. Go back to <b>Apply</b> to set it first. Verification still runs against whichever
                  profile is active now.
                </Note>
              )}

              {!canVerify && verifyHint && (
                <div style={{ marginTop: 12 }}>
                  <Note icon="info">{verifyHint}</Note>
                </div>
              )}

              <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
                <button type="button" className="btn primary lg" onClick={onVerifyNow} disabled={!canVerify}>
                  <Icon name="shield" /> Verify current profile
                </button>
                {!canVerify && (
                  <button type="button" className="btn subtle" onClick={onOpenSetup}>
                    <Icon name="phone" /> Open setup
                  </button>
                )}
                <button type="button" className="btn subtle" onClick={onNewCalibration}>
                  <Icon name="plus" /> New calibration
                </button>
              </div>
              <p className="step-note">
                Verification keeps the installed Windows calibration curve active and measures tone and colour through it. It needs the phone connected and placed in front
                of {record.displayName} again. If the checks pass, the display is within the target limits.
              </p>
            </section>
          )}
        </div>

        <aside className="wizard-side">
          <div className="card summary">
            <h4>Your calibration</h4>
            <div className="summary-row">
              <span className="k">Display</span>
              <span className="v">{record.displayName}</span>
            </div>
            <div className="summary-row">
              <span className="k">Output format</span>
              <span className="v">
                {profile.outputTargetName}
                <div style={{ fontSize: 11.5, color: 'var(--text-3)', fontWeight: 400 }}>{profile.targetCurveLabel}</div>
              </span>
            </div>
            <div className="summary-row">
              <span className="k">Windows profile</span>
              <span className="v">
                {windowsState}
                <div style={{ fontSize: 11.5, color: 'var(--text-3)', fontWeight: 400, overflowWrap: 'anywhere' }}>{windowsDetail}</div>
              </span>
            </div>
          </div>

          <DismissibleTip
            id={`result-${phase}`}
            prefs={prefs}
            onPrefs={onPrefs}
            icon={RESULT_TIPS[phase].icon}
            title={RESULT_TIPS[phase].title}
          >
            {RESULT_TIPS[phase].body}
          </DismissibleTip>

          <div className="card pad wizard-nav">
            {phase !== 'check' && (
              <button type="button" className="btn primary lg" onClick={() => goPhase(RESULT_STEPS[idx + 1].id)}>
                {NEXT_LABEL[phase]} <Icon name="arrowRight" />
              </button>
            )}
            {idx > 0 && (
              <button type="button" className="btn subtle" style={{ width: '100%' }} onClick={() => goPhase(RESULT_STEPS[idx - 1].id)}>
                <Icon name="arrowLeft" /> Back
              </button>
            )}
            {phase === 'check' && (
              <button type="button" className="btn subtle" style={{ width: '100%' }} onClick={onNewCalibration}>
                <Icon name="plus" /> New calibration
              </button>
            )}
          </div>
        </aside>
      </div>

      {record.colour && (
        <details className="disclosure card result-details">
          <summary>
            <span>Full colour estimate (advanced)</span>
            <span className="disclosure-hint">Level B · camera + factory profile</span>
          </summary>
          <div className="result-details-body">
            <ColourReportView report={record.colour} />
          </div>
        </details>
      )}
    </div>
  );
}
