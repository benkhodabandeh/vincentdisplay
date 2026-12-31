import type { ReactNode } from 'react';
import { COLOUR_GATES, type ColourReport } from '../core/camera-colour';
import { Chip, Note } from './common';
import { Icon } from './icons';
import { de2, fmtDateTime } from './util';

function xy(v: { x: number; y: number }): string {
  return `${v.x.toFixed(4)}, ${v.y.toFixed(4)}`;
}

function patchCss(signal: [number, number, number]): string {
  const c = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  return `rgb(${c(signal[0])}, ${c(signal[1])}, ${c(signal[2])})`;
}

const PRIMARY_COLOUR: Record<string, string> = {
  red: '#e8574f',
  green: '#53c784',
  blue: '#5b86e8',
};

const ANCHOR_ROLES = new Set(['white', 'red', 'green', 'blue']);

interface GateRow {
  label: string;
  detail: string;
  value: string;
  limit: string;
  pass: boolean;
}

export function colourGates(report: ColourReport): GateRow[] {
  const g = COLOUR_GATES;
  return [
    {
      label: 'Independent check patches',
      detail: 'Secondaries and grays that were not used to fit the matrix.',
      value: `${report.validation.heldOutCount}`,
      limit: `≥ ${g.minHeldOut}`,
      pass: report.validation.heldOutCount >= g.minHeldOut,
    },
    {
      label: 'Median held-out error',
      detail: 'Chromaticity ΔE₀₀ between the estimate and the additive anchor model.',
      value: de2(report.validation.medianChromaDE),
      limit: `≤ ${g.maxMedianChromaDE}`,
      pass: report.validation.medianChromaDE <= g.maxMedianChromaDE,
    },
    {
      label: 'Worst held-out patch',
      detail: 'Largest chromaticity ΔE₀₀ on a check patch.',
      value: de2(report.validation.maxChromaDE),
      limit: `≤ ${g.maxMaxChromaDE}`,
      pass: report.validation.maxChromaDE <= g.maxMaxChromaDE,
    },
    {
      label: 'Repeatability between passes',
      detail: 'Median chromaticity ΔE₀₀ between two full passes of the same patches.',
      value: de2(report.validation.medianRepeatChromaDE),
      limit: `≤ ${g.maxMedianRepeatDE}`,
      pass: report.validation.medianRepeatChromaDE <= g.maxMedianRepeatDE,
    },
    {
      label: 'Primary separation (condition)',
      detail: 'Ratio of largest to smallest pivot of the camera primary matrix; high means noise is amplified.',
      value: report.validation.matrixPivotRatio.toFixed(2),
      limit: `≤ ${g.maxPivotRatio}`,
      pass: report.validation.matrixPivotRatio <= g.maxPivotRatio,
    },
  ];
}

export function ColourReportView({ report, actions }: { report: ColourReport; actions?: ReactNode }) {
  const gates = colourGates(report);
  const white = report.white;
  const cross = report.factoryCrossCheck;

  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className={`card verdict ${report.trusted ? 'pass' : 'fail'}`}>
        <div className="verdict-main">
          <div className="verdict-chips">
            <Chip tone="info">Level B · Camera + profile estimate</Chip>
            <Chip tone={report.anchor.nominal ? 'warn' : 'muted'}>{report.anchor.nominal ? 'Nominal EDID anchor' : 'Factory ICC anchor'}</Chip>
            <Chip tone={report.trusted ? 'ok' : 'bad'}>{report.trusted ? 'Validation gates passed' : 'Not validated'}</Chip>
          </div>
          <div className="verdict-badge">
            <Icon name={report.trusted ? 'check' : 'x'} width={24} height={24} strokeWidth={2} />
          </div>
          <h2 className="verdict-title">{report.trusted ? 'Colour estimate validated.' : 'Colour estimate not validated.'}</h2>
          <p className="verdict-sub">
            {report.trusted
              ? `Fitted from four anchor patches on the phone camera and checked on ${report.validation.heldOutCount} independent patches (median chromaticity ΔE₀₀ ${de2(report.validation.medianChromaDE)}, worst ${de2(report.validation.maxChromaDE)}). This is a camera + factory-profile estimate, not a colorimeter measurement.`
              : 'At least one validation gate failed, so these numbers are an unvalidated estimate, not a measurement. Read the reasons below before using any value.'}
          </p>
        </div>
        <div className="verdict-side">
          {actions && <div className="verdict-actions">{actions}</div>}
          <div className="row" style={{ gap: 8 }}>
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
              {report.schema} · {fmtDateTime(report.createdAt)}
            </span>
          </div>
        </div>
      </section>

      {report.trustReasons.length > 0 && (
        <section className="card pad">
          <div className="panel-head" style={{ marginBottom: 12 }}>
            <div>
              <h3>Why this result is not validated</h3>
              <p>A failed gate keeps the numbers visible for review but marks them untrustworthy.</p>
            </div>
            <Chip tone="bad">
              {report.trustReasons.length} failed gate{report.trustReasons.length === 1 ? '' : 's'}
            </Chip>
          </div>
          <div className="warn-list">
            {report.trustReasons.map((r, i) => (
              <Note key={i} tone="bad" icon="alert">
                {r}
              </Note>
            ))}
          </div>
        </section>
      )}

      <section className="grid-4">
        <div className="card metric">
          <div className="k">White point · CIE xy</div>
          <div className="v small">
            {white.xy.x.toFixed(4)}, {white.xy.y.toFixed(4)}
          </div>
          <div className="delta">
            CCT {white.cct.toFixed(0)} K · Δu′v′ vs D65 {white.deltaUVFromD65.toFixed(4)}
          </div>
        </div>
        <div className="card metric">
          <div className="k">White vs anchor · ΔE₀₀</div>
          <div className="v">
            {de2(white.chromaDeltaEFromAnchor)}
            <small>ΔE</small>
          </div>
          <div className="delta">chromaticity only · repeat {de2(white.repeatChromaDeltaE)}</div>
        </div>
        <div className="card metric">
          <div className="k">White luminance</div>
          <div className="v">
            {white.luminanceNits != null ? white.luminanceNits.toFixed(1) : '—'}
            {white.luminanceNits != null && <small>cd/m²</small>}
          </div>
          <div className="delta">
            {white.luminanceNits != null ? 'factory-profile luminance × measured white level · estimate' : 'anchor has no luminance tag'}
          </div>
        </div>
        <div className="card metric">
          <div className="k">Repeatability · median ΔE₀₀</div>
          <div className="v">
            {de2(report.validation.medianRepeatChromaDE)}
            <small>ΔE</small>
          </div>
          <div className="delta">between two passes · camera noise floor</div>
        </div>
      </section>

      <div className="grid-2">
        <section className="card pad">
          <div className="panel-head">
            <div>
              <h3>Primaries</h3>
              <p>Measured chromaticity against the anchor's native primaries.</p>
            </div>
            <Chip tone="muted">chromaticity ΔE₀₀</Chip>
          </div>
          <div className="ctable">
            <div className="crow chead">
              <span>Channel</span>
              <span className="num">Measured xy</span>
              <span className="num">Anchor xy</span>
              <span className="num">ΔE₀₀</span>
              <span className="num">Repeat</span>
            </div>
            {report.primaries.map((p) => (
              <div key={p.channel} className="crow">
                <span className="lbl">
                  <span className="chan-dot" style={{ background: PRIMARY_COLOUR[p.channel] }} />
                  <span style={{ textTransform: 'capitalize' }}>{p.channel}</span>
                </span>
                <span className="num">{xy(p.xy)}</span>
                <span className="num">{xy(p.anchorXy)}</span>
                <span className="num">{de2(p.chromaDeltaE)}</span>
                <span className="num">{de2(p.repeatChromaDeltaE)}</span>
              </div>
            ))}
          </div>
          <p className="section-note" style={{ margin: '12px 0 0' }}>
            Anchor primaries are the panel's native primaries from the display profile. The measured values sit on a camera estimate with the held-out error shown below.
          </p>
        </section>

        <section className="card pad">
          <div className="panel-head">
            <div>
              <h3>Gamut coverage</h3>
              <p>Share of each standard's triangle enclosed by the measured primaries.</p>
            </div>
            <Chip tone="info">estimate</Chip>
          </div>
          {Object.entries(report.gamutCoverage).map(([name, v]) => (
            <div key={name} className="cbar-row">
              <span>{name}</span>
              <span className="cbar">
                <span style={{ width: `${Math.max(0, Math.min(100, v * 100))}%` }} />
              </span>
              <span className="num">{(v * 100).toFixed(1)}%</span>
            </div>
          ))}
          <p className="section-note" style={{ margin: '10px 0 0' }}>
            Area of the measured primary triangle that lies inside each standard triangle. It is not a volume or a claim about every colour.
          </p>
        </section>
      </div>

      <section className="card pad">
        <div className="panel-head">
          <div>
            <h3>Validation gates</h3>
            <p>The matrix is fitted on white, red, green and blue only; everything else is an independent check.</p>
          </div>
          <Chip tone={report.trusted ? 'ok' : 'bad'}>{report.trusted ? 'All gates passed' : 'Gate failed'}</Chip>
        </div>
        <div className="gates">
          {gates.map((g) => (
            <div key={g.label} className="gate">
              <span className={`gate-icon ${g.pass ? 'pass' : 'fail'}`}>
                <Icon name={g.pass ? 'check' : 'x'} strokeWidth={2.2} />
              </span>
              <div className="gate-main">
                <div className="gate-label">{g.label}</div>
                <div className="gate-detail">{g.detail}</div>
              </div>
              <div className={`gate-value ${g.pass ? 'pass' : 'fail'}`}>{g.value}</div>
              <div className="gate-limit">{g.limit}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="card pad">
        <div className="panel-head">
          <div>
            <h3>Patch measurements</h3>
            <p>Each patch is the mean camera rate over the two passes; ΔE₀₀ is chromaticity-only against the anchor model (grays are compared to anchor white; luminance is the tone curve's job).</p>
          </div>
          <Chip tone="muted">{report.patches.length} patches</Chip>
        </div>
        <div className="ctable">
          <div className="crow chead" style={{ gridTemplateColumns: '1.5fr 1.2fr 1fr 1fr 1fr' }}>
            <span>Patch</span>
            <span className="num">Measured xy</span>
            <span className="num">Chroma ΔE₀₀</span>
            <span className="num">Repeat ΔE₀₀</span>
            <span className="num">Rel. Y</span>
          </div>
          {report.patches.map((p) => (
            <div key={p.label} className="crow" style={{ gridTemplateColumns: '1.5fr 1.2fr 1fr 1fr 1fr' }}>
              <span className="lbl">
                <span className="chan-dot" style={{ background: patchCss(p.signal) }} />
                <span>{p.label}</span>
                {ANCHOR_ROLES.has(p.role) && (
                  <span style={{ fontSize: 10.5, color: 'var(--text-3)', fontFamily: 'var(--font-mono)' }}>fit</span>
                )}
              </span>
              <span className="num">{xy(p.xy)}</span>
              <span className="num">{de2(p.chromaDeltaE)}</span>
              <span className="num">{de2(p.repeatChromaDeltaE)}</span>
              <span className="num">{p.relativeY.toFixed(3)}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="card pad">
        <div className="panel-head">
          <div>
            <h3>Anchor and method</h3>
            <p>What the estimate is anchored to, and what stays uncertain.</p>
          </div>
          <Chip tone="muted">{report.schema}</Chip>
        </div>
        <div className="kv">
          <div className="kv-row">
            <span className="k">Anchor</span>
            <span className="v" style={{ textAlign: 'right', wordBreak: 'break-word' }}>
              {report.anchor.sourceLabel}
            </span>
          </div>
          <div className="kv-row">
            <span className="k">Anchor type</span>
            <span className="v">{report.anchor.nominal ? 'Nominal EDID (not unit-measured)' : 'Factory / measured ICC profile'}</span>
          </div>
          <div className="kv-row">
            <span className="k">Profile white luminance</span>
            <span className="v">
              {report.anchor.whiteLuminanceNits != null ? `${report.anchor.whiteLuminanceNits.toFixed(1)} cd/m² (luminance tag)` : '—'}
            </span>
          </div>
          <div className="kv-row">
            <span className="k">Matrix condition</span>
            <span className="v mono">{report.validation.matrixPivotRatio.toFixed(2)}</span>
          </div>
        </div>

        {cross && (
          <div style={{ marginTop: 16 }}>
            <Note tone={cross.agrees ? 'ok' : 'warn'} icon={cross.agrees ? 'check' : 'alert'}>
              <b>Phone factory colour matrices (cross-check only):</b>{' '}
              {cross.agrees ? 'their unanchored white agrees with the anchored white' : 'their unanchored white disagrees with the anchored estimate'} — white{' '}
              {cross.unanchoredWhiteXy ? xy(cross.unanchoredWhiteXy) : '—'}
              {cross.distanceToAnchor != null ? `, xy distance ${cross.distanceToAnchor.toFixed(3)}` : ''}
              {cross.spread != null ? `, calibration-set spread ${cross.spread.toFixed(4)}` : ''}.{' '}
              {cross.agrees
                ? 'They are still not used for any value in this report.'
                : 'They were not used for any value in this report; a disagreement this large means the camera publishes generic matrices that do not describe this panel.'}
            </Note>
          </div>
        )}

        <div style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px', fontFamily: 'var(--font-mono)', fontSize: 10, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--text-3)', fontWeight: 500 }}>
            Uncertainty
          </h4>
          <ul style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 6, fontSize: 13, lineHeight: 1.55, color: 'var(--text-2)' }}>
            <li>
              <b>Repeatability</b> (camera noise floor between passes): median ΔE₀₀ {de2(report.uncertainty.repeatabilityChromaDE)}.
            </li>
            <li>
              <b>Held-out model error</b> (secondaries and grays not used in the fit): median ΔE₀₀ {de2(report.uncertainty.heldOutMedianChromaDE)}.
            </li>
            {report.uncertainty.notes.slice(2).map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>

        <details style={{ marginTop: 14 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12.5, color: 'var(--text-2)' }}>Camera-rate → XYZ matrix</summary>
          <pre
            className="mono"
            style={{
              margin: '10px 0 6px',
              padding: '12px 14px',
              borderRadius: 12,
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--stroke)',
              fontSize: 11.5,
              lineHeight: 1.6,
              color: 'var(--text-2)',
              overflowX: 'auto',
            }}
          >
            {[0, 1, 2]
              .map((r) =>
                report.matrix
                  .slice(r * 3, r * 3 + 3)
                  .map((v) => v.toFixed(4).padStart(10))
                  .join('  '),
              )
              .join('\n')}
          </pre>
          <p className="section-note" style={{ margin: '0' }}>
            Rows are X, Y and Z; columns are the camera R, G and B channel rates. Least-squares fit from the white, red, green and blue anchor patches.
          </p>
        </details>
      </section>

      {report.warnings.length > 0 && (
        <section className="card pad">
          <div className="panel-head" style={{ marginBottom: 12 }}>
            <div>
              <h3>Limits of this estimate</h3>
              <p>Always read these together with the numbers.</p>
            </div>
            <Chip tone="warn">
              {report.warnings.length} note{report.warnings.length === 1 ? '' : 's'}
            </Chip>
          </div>
          <div className="warn-list">
            {report.warnings.map((w, i) => (
              <Note key={i} tone="warn" icon="alert">
                {w}
              </Note>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
