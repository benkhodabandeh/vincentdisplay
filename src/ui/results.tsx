import { Fragment, useMemo, useState } from 'react';
import { XYZtoXy } from '../core/color';
import { LIVE_LIMITS } from '../core/live';
import { writeCube3D } from '../core/lut';
import { buildCorrectionLut, TARGETS, type SessionResult } from '../core/session';
import { Chip, Note, TrustChip, VerdictChip } from './common';
import { DeltaBars, GamutChart, LineChart, type BarItem, type GamutPoint, type LineSeries } from './charts';
import { Icon } from './icons';
import { ProfilePanel } from './ProfilePanel';
import { cssRgb, de2, downloadText, fmtDate, fmtDateTime, slug } from './util';

type Tab = 'accuracy' | 'tone' | 'profile' | 'gates' | 'details';

export function exportCube(result: SessionResult, size: 33 | 65): void {
  if (!result.correction) return;
  const lut = buildCorrectionLut(result.correction, size);
  const title = `Vincent Display ${result.target.name} ${result.display.name} Level ${result.level}`.slice(0, 60);
  const cube = writeCube3D(lut, { title, size });
  downloadText(`vincent-${slug(result.target.name)}-${slug(result.display.name)}-${size}.cube`, cube, 'text/plain');
}

export function exportReportJson(result: SessionResult): void {
  downloadText(`vincent-report-${result.id}.json`, JSON.stringify(result, null, 2), 'application/json');
}

export function ResultsView({
  result,
  reverted,
  onRevert,
  onNew,
  onDelete,
  notify,
}: {
  result: SessionResult;
  reverted?: boolean;
  onRevert?: () => void;
  onNew?: () => void;
  onDelete?: () => void;
  notify: (msg: string, tone?: 'ok' | 'bad') => void;
}) {
  const [tab, setTab] = useState<Tab>('accuracy');
  const target = TARGETS.find((t) => t.id === result.target.id);
  const isDiag = result.verdict === 'diagnostic';
  const tone = result.verdict === 'pass' ? 'pass' : result.verdict === 'fail' ? 'fail' : 'diagnostic';
  const after = result.after;
  const before = result.before;

  const gamutPoints: GamutPoint[] = useMemo(() => {
    if (!result.verify) return [];
    const out: GamutPoint[] = [];
    for (const v of result.verify) {
      if (!v.afterXyz || v.role === 'black' || v.role === 'white' || v.nearFloor) continue;
      const xy = XYZtoXy(v.afterXyz);
      out.push({ x: xy.x, y: xy.y, color: cssRgb(v.signal[0], v.signal[1], v.signal[2]), title: `${v.label} · ΔE ${v.dEAfter?.toFixed(2) ?? '—'}` });
    }
    return out;
  }, [result.verify]);

  const whiteMeasured = useMemo(() => {
    const w = result.verify?.[0]?.afterXyz;
    return w ? XYZtoXy(w) : null;
  }, [result.verify]);

  const bars: BarItem[] = useMemo(() => {
    if (!result.verify) return [];
    return result.verify
      .filter((v) => (v.role === 'gray' || v.role === 'verify') && v.dEAfter !== null && !v.nearFloor)
      .map((v) => ({
        label: v.label,
        value: v.dEAfter ?? 0,
        color: (v.dEAfter ?? 0) <= 3 ? '#6fd6a4' : (v.dEAfter ?? 0) <= 5 ? '#efc36b' : '#f07f6e',
      }));
  }, [result.verify]);

  const worst = useMemo(() => {
    if (!result.verify) return [];
    return [...result.verify]
      .filter((v) => v.dEAfter !== null && !v.nearFloor && v.role !== 'white' && v.role !== 'black')
      .sort((a, b) => (b.dEAfter ?? 0) - (a.dEAfter ?? 0))
      .slice(0, 4);
  }, [result.verify]);

  const toneSeries: LineSeries[] = useMemo(() => {
    if (isDiag && result.diagnostic) {
      const pts = result.diagnostic.points;
      return [
        { name: 'Target curve', color: '#e6c48a', dash: '5 5', width: 1.6, points: pts.map((p) => [p.signal, p.targetRel]) },
        { name: 'Measured (relative)', color: '#b7a4f2', width: 2.2, dots: true, points: pts.map((p) => [p.signal, p.rel]) },
      ];
    }
    if (!result.tone) return [];
    const targetPts: Array<[number, number]> = [[0, 0], ...result.tone.map((p) => [p.signal, p.targetRel] as [number, number]), [1, 1]];
    const beforePts: Array<[number, number]> = [[0, 0]];
    for (const p of result.tone) if (p.beforeRel !== null) beforePts.push([p.signal, p.beforeRel]);
    beforePts.push([1, 1]);
    const whiteY = result.verify?.[0]?.afterXyz?.[1] ?? 0;
    const afterPts: Array<[number, number]> = [[0, 0]];
    for (const v of result.verify ?? []) {
      if (v.role === 'gray' && v.afterXyz && whiteY > 0 && !v.nearFloor) afterPts.push([v.signal[0], v.afterXyz[1] / whiteY]);
    }
    afterPts.push([1, 1]);
    afterPts.sort((a, b) => a[0] - b[0]);
    beforePts.sort((a, b) => a[0] - b[0]);
    return [
      { name: 'Target curve', color: '#e6c48a', dash: '5 5', width: 1.6, points: targetPts },
      { name: 'Before', color: 'rgba(255,255,255,0.4)', width: 1.8, points: beforePts },
      { name: 'After', color: '#6fd6a4', width: 2.4, dots: true, points: afterPts },
    ];
  }, [result, isDiag]);

  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
      notify('Report JSON copied to the clipboard');
    } catch {
      notify('Clipboard is not available. Use Export report instead.', 'bad');
    }
  };

  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className={`card verdict ${tone}`}>
        <div className="verdict-main">
          <div className="verdict-chips">
            <TrustChip level={result.level} simulated={result.simulated} />
            <Chip tone="muted">{result.target.name}</Chip>
            {!isDiag && result.target.luminanceReached !== null && (
              <Chip tone="muted">{result.target.luminanceReached.toFixed(0)} cd/m²</Chip>
            )}
            <Chip tone={result.simulated ? 'muted' : 'info'}>{result.simulated ? 'Simulated session' : 'Live phone · Wi-Fi link'}</Chip>
            {reverted && <Chip tone="warn">Simulated display reverted</Chip>}
          </div>
          <div className={`verdict-badge`}>
            <Icon name={result.verdict === 'pass' ? 'check' : result.verdict === 'fail' ? 'x' : 'eye'} width={24} height={24} strokeWidth={2} />
          </div>
          <h2 className="verdict-title">
            {result.verdict === 'pass' ? 'Calibrated.' : result.verdict === 'fail' ? 'Gates not met.' : 'Diagnostic complete.'}
          </h2>
          <p className="verdict-sub">
            {result.verdict === 'pass' &&
              `${result.display.name} now meets ${result.target.name} at ${result.target.luminanceReached?.toFixed(1)} cd/m². The result is checked on ${result.verify?.length ?? 0} independent patches, read through the same phone and anchor.`}
            {result.verdict === 'fail' &&
              'The correction improves the display, but at least one quality gate failed. The profile is not marked as calibrated. Read the failed gates below for the cause and the next action.'}
            {isDiag &&
              'Black-subtracted tone curve shape is measured relative to the native white of the display. The red, green and blue ramps also give a tone response for each channel, used for a profile only when full-drive additivity passes; otherwise all three channels use the gray curve. Level C makes no claims about absolute color, cd/m², white point or gamut. A Level C profile can be exported and set in Windows Color Management from the Profile tab.'}
          </p>
        </div>
        <div className="verdict-side">
          <div className="verdict-actions">
            {onNew && (
              <button className="btn primary" onClick={onNew}>
                <Icon name="plus" /> New calibration
              </button>
            )}
            {!isDiag && result.correction && (
              <>
                <button className="btn subtle" onClick={() => exportCube(result, 33)}>
                  <Icon name="download" /> .cube 33³
                </button>
                <button className="btn subtle" onClick={() => exportCube(result, 65)}>
                  <Icon name="download" /> .cube 65³
                </button>
              </>
            )}
            <button
              className="btn subtle"
              onClick={() => {
                exportReportJson(result);
                notify('Report exported as JSON');
              }}
            >
              <Icon name="report" /> Export report
            </button>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
              {result.id} · {fmtDateTime(result.createdAt)}
            </span>
          </div>
          {
            <div className="row" style={{ gap: 6 }}>
              <button className="btn ghost sm" onClick={copyReport}>
                Copy JSON
              </button>
              {onRevert && !reverted && !isDiag && result.simulated && (
                <button className="btn ghost sm" onClick={onRevert}>
                  <Icon name="revert" /> Revert simulated display
                </button>
              )}
              {onDelete && (
                <button className="btn ghost sm" onClick={onDelete} style={{ color: 'var(--bad)' }}>
                  Delete
                </button>
              )}
            </div>
          }
        </div>
      </section>

      {isDiag && result.diagnostic && (
        <section className="grid-4">
          <div className="card metric">
            <div className="k">Measured gray gamma</div>
            <div className="v">
              {result.diagnostic.measuredGamma.toFixed(2)}
              <small>γ</small>
            </div>
            <div className="delta">target: {result.diagnostic.gammaTarget}</div>
          </div>
          <div className="card metric">
            <div className="k">Tone deviation from target</div>
            <div className="v">
              {result.diagnostic.maxDevPct.toFixed(1)}
              <small>% of white</small>
            </div>
            <div className="delta">largest deviation, signal ≥ 5%</div>
          </div>
          <div className="card metric">
            <div className="k">Primary channel ratio</div>
            <div className="v">
              {(result.diagnostic.channelBalance.rg * 100).toFixed(1)}
              <small>% R/G</small>
            </div>
            <div className="delta">
              B/G {(result.diagnostic.channelBalance.bg * 100).toFixed(1)}% · 50% primary patches, each against its own full drive · camera crosstalk cancels
            </div>
          </div>
          <div className="card metric">
            <div className="k">Trust claims</div>
            <div className="v" style={{ fontSize: 26 }}>
              None
            </div>
            <div className="delta">No ΔE, no nits, no white point, no gamut</div>
          </div>
        </section>
      )}

      {!isDiag && after && (
        <section className="grid-4">
          <div className="card metric">
            <div className="k">Color accuracy · avg ΔE*00</div>
            <div className="v">
              {de2(after.overallAvg)}
              <small>ΔE</small>
            </div>
            <div className="delta">
              <s>before {de2(before?.overallAvg)}</s> → <b>{de2(after.overallAvg)}</b>
              <span>· max {de2(after.overallMax)}</span>
            </div>
          </div>
          <div className="card metric">
            <div className="k">White point · ΔE*00</div>
            <div className="v">
              {de2(after.whitePointDE)}
              <small>ΔE</small>
            </div>
            <div className="delta">
              <s>before {de2(before?.whitePointDE)}</s> → <b>{de2(after.whitePointDE)}</b>
              <span>· target {result.target.whiteName}</span>
            </div>
          </div>
          <div className="card metric">
            <div className="k">Grayscale · avg / max</div>
            <div className="v">
              {de2(after.grayAvg)}
              <small>/ {de2(after.grayMax)}</small>
            </div>
            <div className="delta">
              <s>before {de2(before?.grayAvg)}</s> → <b>{de2(after.grayAvg)}</b>
              <span>avg ΔE</span>
            </div>
          </div>
          <div className="card metric">
            <div className="k">White luminance</div>
            <div className="v">
              {after.luminanceMeasured.toFixed(1)}
              <small>cd/m²</small>
            </div>
            <div className="delta">
              target {result.target.luminanceRequested} cd/m² ·{' '}
              <b style={{ color: Math.abs(after.luminanceDevPct) <= 5 ? 'var(--ok)' : 'var(--bad)' }}>
                {after.luminanceDevPct >= 0 ? '+' : ''}
                {after.luminanceDevPct.toFixed(2)}%
              </b>
            </div>
          </div>
        </section>
      )}

      <div className="tabs">
        {(['accuracy', 'tone', ...(isDiag ? (['profile'] as Tab[]) : []), 'gates', 'details'] as Tab[]).map((t) => (
          <button key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
            {t === 'accuracy' ? (isDiag ? 'Overview' : 'Accuracy') : t === 'tone' ? 'Tone curve' : t === 'profile' ? 'Profile' : t === 'gates' ? 'Gates' : 'Details'}
          </button>
        ))}
      </div>

      {tab === 'accuracy' && !isDiag && target && (
        <section className="card panel">
          <div className="panel-head">
            <div>
              <h3>Gamut and color accuracy</h3>
              <p>
                Dashed triangle: native gamut measured through the anchor. Gold triangle: {target.name}. Dots: verification patches after
                calibration, plotted by measured chromaticity.
              </p>
            </div>
            <Chip tone={result.coverage !== null && result.coverage >= 0.995 ? 'ok' : 'warn'}>{result.coverageLabel}</Chip>
          </div>
          <div className="chart-layout">
            <div>
              <GamutChart
                target={[target.primaries.red, target.primaries.green, target.primaries.blue]}
                native={result.native.primaries}
                points={gamutPoints}
                whiteTarget={target.white}
                whiteMeasured={whiteMeasured}
                targetLabel={target.name}
              />
              <div className="legend">
                <span className="legend-item">
                  <span className="legend-swatch" style={{ background: 'rgba(230,196,138,0.9)' }} /> {target.name} target
                </span>
                <span className="legend-item">
                  <span className="legend-swatch" style={{ background: 'rgba(255,255,255,0.45)' }} /> Native (measured)
                </span>
                <span className="legend-item">
                  <span className="legend-dot" style={{ background: '#fff' }} /> Measured white
                </span>
              </div>
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="kv" style={{ gridTemplateColumns: '1fr' }}>
                <div className="kv-row">
                  <span className="k">Native white</span>
                  <span className="v mono">
                    x {result.native.whiteXy.x.toFixed(4)} · y {result.native.whiteXy.y.toFixed(4)}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="k">Native peak white</span>
                  <span className="v mono">{result.native.peakNits?.toFixed(1)} cd/m²</span>
                </div>
                <div className="kv-row">
                  <span className="k">Native black</span>
                  <span className="v mono">{result.native.blackNits !== null ? `${result.native.blackNits.toFixed(3)} cd/m²` : 'below instrument floor'}</span>
                </div>
                <div className="kv-row">
                  <span className="k">Panel coverage of {target.name}</span>
                  <span className="v mono">{result.coverage !== null ? `${(result.coverage * 100).toFixed(1)}%` : '—'}</span>
                </div>
              </div>
              <h4 style={{ margin: '22px 0 10px', fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--text-3)', fontWeight: 500 }}>
                Largest remaining errors
              </h4>
              <div className="stack" style={{ gap: 8 }}>
                {worst.map((w) => (
                  <div key={w.label} className="row between">
                    <span className="row" style={{ gap: 9 }}>
                      <span
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: 4,
                          background: cssRgb(w.signal[0], w.signal[1], w.signal[2]),
                          border: '1px solid rgba(255,255,255,0.18)',
                          display: 'inline-block',
                        }}
                      />
                      <span style={{ fontSize: 13 }}>{w.label}</span>
                    </span>
                    <span className="mono" style={{ fontSize: 12.5, color: (w.dEAfter ?? 0) <= 3 ? 'var(--ok)' : 'var(--warn)' }}>
                      ΔE {w.dEAfter?.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="divider" />
          <div className="panel-head" style={{ marginBottom: 6 }}>
            <div>
              <h3>Verification patch errors</h3>
              <p>
                Before: average ΔE {de2(before?.overallAvg)}, maximum {de2(before?.overallMax)}. After: average ΔE {de2(after?.overallAvg)}, maximum{' '}
                {de2(after?.overallMax)}. Dark patches near the noise floor are listed separately and left out of this chart.
              </p>
            </div>
          </div>
          <DeltaBars items={bars} maxLimit={3.0} avgLimit={1.5} />
        </section>
      )}

      {tab === 'accuracy' && isDiag && result.diagnostic && (
        <section className="card panel">
          <div className="panel-head">
            <div>
              <h3>What Level C measured</h3>
              <p>The diagnostic shows how the gray ramp behaves relative to the display native white. It cannot see absolute color or brightness.</p>
            </div>
          </div>
          <div className="kv" style={{ gridTemplateColumns: '1fr' }}>
            <div className="kv-row">
              <span className="k">Display white point</span>
              <span className="v">Not measured at Level C</span>
            </div>
            <div className="kv-row">
              <span className="k">Peak luminance (cd/m²)</span>
              <span className="v">Not measured at Level C</span>
            </div>
            <div className="kv-row">
              <span className="k">Gamut coverage</span>
              <span className="v">Not measured at Level C</span>
            </div>
            <div className="kv-row">
              <span className="k">Full-drive additivity</span>
              <span className="v">
                {result.diagnostic.additivity ? (
                  <>
                    {result.diagnostic.additivity.passed ? 'Passed' : 'Failed'}: full white is {result.diagnostic.additivity.a.map((v) => `${(v * 100).toFixed(1)}%`).join(' / ')} of the full
                    red + green + blue sum; largest deviation {result.diagnostic.additivity.devPct.toFixed(2)}% (limit {result.diagnostic.additivity.limitPct.toFixed(1)}%).{' '}
                    {result.diagnostic.additivity.passed
                      ? 'Per-channel curves are allowed where a channel ramp was reliable.'
                      : 'Per-channel curves are not used; all three channels use the gray curve.'}
                  </>
                ) : (
                  'Not checked in this session. Per-channel curves are not used; all three channels use the gray curve.'
                )}
              </span>
            </div>
            <div className="kv-row">
              <span className="k">Calibration profile</span>
              <span className="v">
                Level C profile on the Profile tab: black-subtracted gray tone curve, plus measured per-channel curves only when full-drive additivity passed; otherwise all
                channels use the gray curve. sRGB primaries and D65 white are written as a labelled assumption (not measured); you can set the profile in Windows Color
                Management from that tab.
              </span>
            </div>
          </div>
          <div style={{ marginTop: 16 }}>
            <Note tone="warn" icon="alert">
              {result.diagnostic.note} To claim absolute accuracy, create a reference anchor for this phone and display pair (Level A).
            </Note>
          </div>
        </section>
      )}

      {isDiag && result.live && (
        <section className="grid-4">
          <div className="card metric">
            <div className="k">Readings accepted</div>
            <div className="v">
              {result.live.readings.length}
              <small>patches</small>
            </div>
            <div className="delta">
              {result.live.rejected} discarded · {(result.live.durationMs / 1000).toFixed(1)} s
            </div>
          </div>
          <div className="card metric">
            <div className="k">Reading noise · mean</div>
            <div className="v">
              {result.live.meanNoisePct.toFixed(2)}
              <small>%</small>
            </div>
            <div className="delta">max {result.live.maxNoisePct.toFixed(2)}% · frame standard error</div>
          </div>
          <div className="card metric">
            <div className="k">White drift</div>
            <div className="v">
              {result.live.driftPct.toFixed(2)}
              <small>%</small>
            </div>
            <div className="delta">first white against last white · limit {LIVE_LIMITS.maxDriftPct}%</div>
          </div>
          <div className="card metric">
            <div className="k">Capture</div>
            <div className="v" style={{ fontSize: 20 }}>
              {result.live.device}
            </div>
            <div className="delta">
              camera {result.live.cameraId} · {result.live.hardwareLevel} · {result.live.rawFormat}
            </div>
          </div>
        </section>
      )}

      {tab === 'tone' && (
        <section className="card panel">
          <div className="panel-head">
            <div>
              <h3>{isDiag ? 'Gray tracking relative to native white' : 'Tone response before and after'}</h3>
              <p>
                {isDiag
                  ? 'Measured black-subtracted gray response (relative to native white) against the target tone curve.'
                  : 'Relative luminance of the gray ramp against the target curve. The flat before-line shows the display running at its native level and gamma.'}
              </p>
            </div>
          </div>
          <div className="chart-layout">
            <div>
              <LineChart series={toneSeries} xLabel="INPUT SIGNAL" yLabel="RELATIVE LUMINANCE" />
              <div className="legend">
                {toneSeries.map((s) => (
                  <span key={s.name} className="legend-item">
                    <span className="legend-swatch" style={{ background: s.color }} /> {s.name}
                  </span>
                ))}
              </div>
            </div>
            <div>
              <div className="kv" style={{ gridTemplateColumns: '1fr' }}>
                {!isDiag && result.model && (
                  <>
                    <div className="kv-row">
                      <span className="k">Fitted channel gamma (R / G / B)</span>
                      <span className="v mono">
                        {result.model.gamma.map((g) => g.toFixed(2)).join(' / ')}
                      </span>
                    </div>
                    <div className="kv-row">
                      <span className="k">Target tone curve</span>
                      <span className="v mono">{target ? `${result.target.curve === 'srgb' ? 'sRGB piecewise' : result.target.curve === 'bt1886' ? 'BT.1886' : `gamma ${result.target.gamma}`}` : result.target.curve}</span>
                    </div>
                    <div className="kv-row">
                      <span className="k">White-point gains (R / G / B)</span>
                      <span className="v mono">{result.gains?.map((g) => `${(g * 100).toFixed(1)}%`).join(' / ')}</span>
                    </div>
                  </>
                )}
                {isDiag && result.diagnostic && (
                  <>
                    <div className="kv-row">
                      <span className="k">Measured gray gamma</span>
                      <span className="v mono">{result.diagnostic.measuredGamma.toFixed(3)}</span>
                    </div>
                    <div className="kv-row">
                      <span className="k">Target</span>
                      <span className="v mono">{result.diagnostic.gammaTarget}</span>
                    </div>
                    <div className="kv-row">
                      <span className="k">Largest deviation</span>
                      <span className="v mono">{result.diagnostic.maxDevPct.toFixed(2)}% of white</span>
                    </div>
                    <div className="kv-row">
                      <span className="k">Channel balance at 50% drive</span>
                      <span className="v mono">
                        R/G {(result.diagnostic.channelBalance.rg * 100).toFixed(2)}% · B/G {(result.diagnostic.channelBalance.bg * 100).toFixed(2)}%
                      </span>
                    </div>
                    {result.diagnostic.channelTone && result.diagnostic.channelTone.length > 0 && (
                      <div className="kv-row">
                        <span className="k">Channel tone (γ R / G / B)</span>
                        <span className="v mono">
                          {result.diagnostic.channelTone.map((t) => `${t.channel.toUpperCase()} ${t.reliable ? t.gamma.toFixed(2) : 'not reliable'}`).join(' · ')}
                        </span>
                      </div>
                    )}
                    <div className="kv-row">
                      <span className="k">Channel curves in profile</span>
                      <span className="v">
                        {result.diagnostic.additivity
                          ? result.diagnostic.additivity.passed
                            ? 'Per-channel curves used where the channel ramp was reliable.'
                            : 'Additivity failed: all three channels use the gray curve.'
                          : 'Additivity not checked: all three channels use the gray curve.'}
                      </span>
                    </div>
                  </>
                )}
                {!isDiag && result.luminanceLimited && (
                  <div style={{ marginTop: 14 }}>
                    <Note tone="warn" icon="alert">
                      Requested {result.target.luminanceRequested} cd/m², but the panel reaches {result.target.luminanceReached?.toFixed(1)} cd/m² at this
                      white point. The correction is clamped to the reachable level.
                    </Note>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {tab === 'profile' && isDiag && <ProfilePanel result={result} notify={notify} />}

      {tab === 'gates' && (
        <section className="card panel">
          <div className="panel-head">
            <div>
              <h3>Quality gates</h3>
              <p>Project limits from the blueprint. A gate that fails is reported; there is no override on a certified report.</p>
            </div>
            <VerdictChip verdict={result.verdict} />
          </div>
          <div className="gates">
            {result.gates.map((g) => (
              <div key={g.id} className="gate">
                <span className={`gate-icon ${g.passed === null ? 'na' : g.passed ? 'pass' : 'fail'}`}>
                  <Icon name={g.passed === null ? 'info' : g.passed ? 'check' : 'x'} strokeWidth={2.2} />
                </span>
                <div className="gate-main">
                  <div className="gate-label">{g.label}</div>
                  <div className="gate-detail">{g.detail}</div>
                </div>
                <span className="gate-limit">{g.limit}</span>
                <span className={`gate-value ${g.passed === null ? '' : g.passed ? 'pass' : 'fail'}`}>{g.value}</span>
              </div>
            ))}
          </div>
          {result.warnings.length > 0 && (
            <>
              <div className="divider" />
              <h4 style={{ margin: '0 0 12px', fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--text-3)', fontWeight: 500 }}>
                Warnings and notes
              </h4>
              <div className="warn-list">
                {result.warnings.map((w, i) => (
                  <Note key={i} tone={/failed/i.test(w) ? 'bad' : 'warn'} icon={/failed/i.test(w) ? 'alert' : 'info'}>
                    {w}
                  </Note>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {tab === 'details' && (
        <section className="card panel">
          <div className="panel-head">
            <div>
              <h3>Report details</h3>
              <p>Everything needed to reproduce this result from saved raw data and the software version.</p>
            </div>
            <Chip tone="muted">{result.simulated ? 'Simulated hardware' : 'Live hardware'}</Chip>
          </div>
          <div className="kv">
            <div>
              <div className="kv-row">
                <span className="k">Trust level</span>
                <span className="v">{result.levelName}</span>
              </div>
              <div className="kv-row">
                <span className="k">Display</span>
                <span className="v">
                  {result.display.name} · {result.display.technology}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">Display mode</span>
                <span className="v mono">
                  {result.display.connection} · {result.display.refreshHz} Hz · {result.display.bitDepth}-bit · {result.display.hdr ? 'HDR capable' : 'SDR'}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">EDID ID</span>
                <span className="v mono">{result.display.edid}</span>
              </div>
              <div className="kv-row">
                <span className="k">Phone and camera</span>
                <span className="v">
                  {result.phone.name} · camera {result.phone.cameraId}
                </span>
              </div>
              {result.preflight ? (
                <>
                  <div className="kv-row">
                    <span className="k">RAW format</span>
                    <span className="v mono">
                      {result.preflight.rawFormat} · {result.preflight.rawBitDepth}-bit {result.preflight.cfa}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Sensor floor (noise)</span>
                    <span className="v mono">{result.preflight.noiseFloorNits.toFixed(3)} cd/m²</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Phone linearity error</span>
                    <span className="v mono">{result.preflight.linearityErrorPct.toFixed(2)}%</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Flicker analysis</span>
                    <span className="v mono">
                      {result.preflight.flicker.detected
                        ? `PWM ~${result.preflight.flicker.hz} Hz · ripple ${result.preflight.flicker.ripplePct.toFixed(2)}%`
                        : 'No PWM detected'}
                    </span>
                  </div>
                </>
              ) : result.live ? (
                <>
                  <div className="kv-row">
                    <span className="k">RAW format</span>
                    <span className="v mono">{result.live.rawFormat}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Hardware level</span>
                    <span className="v mono">{result.live.hardwareLevel}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Exposure range</span>
                    <span className="v mono">
                      {result.live.exposureRangeMs[0].toFixed(2)}–{result.live.exposureRangeMs[1].toFixed(0)} ms
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">ISO range</span>
                    <span className="v mono">
                      {result.live.isoRange[0]}–{result.live.isoRange[1]}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Bridge version</span>
                    <span className="v mono">v{result.live.bridgeVersion || '—'}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Readings / discarded</span>
                    <span className="v mono">
                      {result.live.readings.length} / {result.live.rejected}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Session duration</span>
                    <span className="v mono">{(result.live.durationMs / 1000).toFixed(1)} s</span>
                  </div>
                </>
              ) : null}
              <div className="kv-row">
                <span className="k">OS build / camera ID at anchor</span>
                <span className="v mono">
                  {result.phone.osBuild} · cam {result.phone.cameraId}
                </span>
              </div>
            </div>
            <div>
              <div className="kv-row">
                <span className="k">Anchor</span>
                <span className="v">{result.anchor ? `Level ${result.anchor.level} · ${result.anchor.instrument}` : 'None (Level C)'}</span>
              </div>
              {result.anchor && (
                <>
                  <div className="kv-row">
                    <span className="k">Anchor created</span>
                    <span className="v mono">{fmtDate(result.anchor.createdAt)}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Anchor validation (24 unseen patches)</span>
                    <span className="v mono">
                      avg {result.anchor.validation.avgDE.toFixed(2)} · max {result.anchor.validation.maxDE.toFixed(2)} ΔE
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">Anchor uncertainty</span>
                    <span className="v mono">±{result.anchor.uncertaintyDE.toFixed(2)} ΔE</span>
                  </div>
                </>
              )}
              <div className="kv-row">
                <span className="k">Target</span>
                <span className="v">
                  {result.target.name} · {result.target.whiteName} · {result.target.curve}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">Luminance requested / reached</span>
                <span className="v mono">
                  {result.target.luminanceRequested} / {result.target.luminanceReached !== null ? `${result.target.luminanceReached.toFixed(1)} cd/m²` : '—'}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">White repeatability (10 reads)</span>
                <span className="v mono">{isDiag ? 'Not measured at Level C' : `${result.warmup.repeatabilityDE.toFixed(3)} ΔE`}</span>
              </div>
              <div className="kv-row">
                <span className="k">Drift during session</span>
                <span className="v mono">
                  {isDiag
                    ? result.live
                      ? `${result.live.driftPct.toFixed(2)} % (first white against last white)`
                      : 'Not measured at Level C'
                    : `${result.warmup.driftDE.toFixed(3)} ΔE`}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">Rejected readings</span>
                <span className="v mono">{result.rejectedReadings}</span>
              </div>
              <div className="kv-row">
                <span className="k">Verification patches</span>
                <span className="v mono">{isDiag ? 'Not in Level C' : (result.verify?.length ?? 0)}</span>
              </div>
              <div className="kv-row">
                <span className="k">Software</span>
                <span className="v mono">
                  {result.software.name} {result.software.version}
                </span>
              </div>
              <div className="kv-row">
                <span className="k">Creator</span>
                <span className="v">
                  {result.software.creator} · github.com/{result.software.github}
                </span>
              </div>
            </div>
          </div>
          {result.anchor && (
            <>
              <div className="divider" />
              <h4 style={{ margin: '0 0 10px', fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--text-3)', fontWeight: 500 }}>
                Anchor matrix · camera RGB → XYZ (cd/m²)
              </h4>
              <div className="mono" style={{ fontSize: 12, color: 'var(--text-2)', display: 'grid', gridTemplateColumns: 'repeat(3, max-content)', gap: '4px 22px' }}>
                {result.anchor.matrix.map((v, i) => (
                  <span key={i}>{v.toFixed(1).padStart(8, ' ')}</span>
                ))}
              </div>
            </>
          )}
          {result.live && (
            <>
              <div className="divider" />
              <h4 style={{ margin: '0 0 12px', fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--text-3)', fontWeight: 500 }}>
                Raw readings · live phone
              </h4>
              <div style={{ overflowX: 'auto' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '44px minmax(110px, 1.4fr) 78px 62px repeat(3, 74px) 60px 56px', gap: '6px 10px', fontSize: 12, minWidth: 640, alignItems: 'center' }}>
                  {['#', 'Patch', 'Exposure', 'Frames', 'R', 'G', 'B', 'σ %', 'Flags'].map((h) => (
                    <span key={h} style={{ fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--text-3)' }}>
                      {h}
                    </span>
                  ))}
                  {result.live.readings.map((r) => (
                    <Fragment key={r.patchId}>
                      <span className="mono" style={{ color: 'var(--text-3)' }}>
                        {r.patchId}
                      </span>
                      <span className="row" style={{ gap: 8 }}>
                        <span
                          style={{
                            width: 12,
                            height: 12,
                            borderRadius: 3,
                            background: cssRgb(r.signal[0], r.signal[1], r.signal[2]),
                            border: '1px solid rgba(255,255,255,0.18)',
                            display: 'inline-block',
                            flexShrink: 0,
                          }}
                        />
                        {r.label}
                      </span>
                      <span className="mono">{r.exposureMs.toFixed(1)} ms</span>
                      <span className="mono">{r.frames}</span>
                      <span className="mono">{r.mean[0].toFixed(4)}</span>
                      <span className="mono">{r.mean[1].toFixed(4)}</span>
                      <span className="mono">{r.mean[2].toFixed(4)}</span>
                      <span className="mono">{r.stdErrorPct.toFixed(2)}</span>
                      <span className="mono" style={{ color: r.flags.length ? 'var(--warn)' : 'var(--text-3)' }}>
                        {r.flags.length ? r.flags.join(', ') : '—'}
                      </span>
                    </Fragment>
                  ))}
                </div>
              </div>
            </>
          )}
          <div className="divider" />
          {result.simulated ? (
            <Note icon="info">
              This session ran on the built-in simulator (virtual display and virtual RAW camera). Open the installed Windows app and connect the phone for live
              sessions. Verifying with the same phone proves consistency; it cannot detect a wrong anchor.
            </Note>
          ) : (
            <Note icon="info">
              This session ran on the live phone camera over the Wi-Fi or hotspot link. The phone returned RAW camera signal and patch IDs; the PC checked the IDs, adapted
              the exposure and computed the Level C diagnostic. A phone camera is not a calibrated colorimeter, so this report makes no ΔE, cd/m², white point
              or gamut claims.
            </Note>
          )}
        </section>
      )}
    </div>
  );
}
