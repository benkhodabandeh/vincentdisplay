import { Chip, TrustChip } from './common';
import { ColourReportView } from './ColourReportView';
import { Icon } from './icons';
import { ResultsView } from './results';
import type { ColourReportRecord, ReportRecord } from './store';
import { de2, downloadText, fmtDateTime } from './util';

export function Reports({
  reports,
  openId,
  onOpen,
  onRevert,
  onDelete,
  colourReports,
  openColourId,
  onOpenColour,
  onDeleteColour,
  notify,
}: {
  reports: ReportRecord[];
  openId: string | null;
  onOpen: (id: string | null) => void;
  onRevert: (id: string) => void;
  onDelete: (id: string) => void;
  colourReports: ColourReportRecord[];
  openColourId: string | null;
  onOpenColour: (id: string | null) => void;
  onDeleteColour: (id: string) => void;
  notify: (msg: string, tone?: 'ok' | 'bad') => void;
}) {
  const selected = openId ? reports.find((r) => r.id === openId) ?? null : null;
  const selectedColour = openColourId ? colourReports.find((r) => r.id === openColourId) ?? null : null;

  if (selectedColour) {
    const report = selectedColour.report;
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <button className="btn ghost sm" style={{ marginLeft: -12, marginBottom: 10 }} onClick={() => onOpenColour(null)}>
              <Icon name="arrowLeft" /> All reports
            </button>
            <div className="eyebrow">Saved colour estimate</div>
            <h1 className="display">
              Colour, <em>estimated.</em>
            </h1>
            <p className="lede">{report.anchor.sourceLabel}</p>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Chip tone="info">Level B · estimate</Chip>
            <Chip tone={report.trusted ? 'ok' : 'bad'}>{report.trusted ? 'Validated' : 'Not validated'}</Chip>
          </div>
        </div>
        <ColourReportView
          report={report}
          actions={
            <>
              <button
                className="btn subtle"
                onClick={() => {
                  downloadText(`${selectedColour.id}.json`, JSON.stringify(report, null, 2), 'application/json');
                  notify('Colour report exported as JSON');
                }}
              >
                <Icon name="download" /> Export JSON
              </button>
              <button
                className="btn ghost sm"
                style={{ color: 'var(--bad)' }}
                onClick={() => {
                  onDeleteColour(selectedColour.id);
                  onOpenColour(null);
                  notify('Colour report deleted');
                }}
              >
                Delete
              </button>
            </>
          }
        />
      </div>
    );
  }

  if (selected) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <button className="btn ghost sm" style={{ marginLeft: -12, marginBottom: 10 }} onClick={() => onOpen(null)}>
              <Icon name="arrowLeft" /> All reports
            </button>
            <div className="eyebrow">Saved report</div>
            <h1 className="display">
              {selected.result.display.name} · <em>{selected.result.target.name}</em>
            </h1>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <TrustChip level={selected.result.level} short simulated={selected.result.simulated} />
            <Chip tone={selected.result.verdict === 'pass' ? 'ok' : selected.result.verdict === 'fail' ? 'bad' : 'violet'}>
              {selected.result.verdict === 'pass' ? 'Passed' : selected.result.verdict === 'fail' ? 'Failed' : 'Diagnostic'}
            </Chip>
            {selected.reverted && <Chip tone="warn">Reverted</Chip>}
          </div>
        </div>
        <ResultsView
          result={selected.result}
          reverted={selected.reverted}
          notify={notify}
          onRevert={() => {
            onRevert(selected.id);
            notify('Simulated display restored to its native state', 'ok');
          }}
          onDelete={() => {
            onDelete(selected.id);
            onOpen(null);
            notify('Report deleted');
          }}
        />
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">History</div>
          <h1 className="display">
            Saved <em>reports.</em>
          </h1>
          <p className="lede">Every session is stored on this device with its trust level, anchor, raw numbers and warnings.</p>
        </div>
        <Chip tone="muted">{reports.length + colourReports.length} saved</Chip>
      </div>

      <section className="card list-card">
        {reports.length === 0 ? (
          <div className="empty">
            <strong>Nothing here yet</strong>
            Finished calibration sessions are saved here automatically. Start one from the Calibrate page.
          </div>
        ) : (
          reports.map((r) => {
            const diag = r.result.verdict === 'diagnostic' ? r.result.diagnostic : null;
            return (
              <button key={r.id} className="report-row" onClick={() => onOpen(r.id)}>
                <span className={`gate-icon ${r.result.verdict === 'pass' ? 'pass' : r.result.verdict === 'fail' ? 'fail' : 'na'}`}>
                  <Icon name={r.result.verdict === 'pass' ? 'check' : r.result.verdict === 'fail' ? 'x' : 'eye'} strokeWidth={2.2} />
                </span>
                <div className="report-main">
                  <div className="t">
                    {r.result.display.name} · {r.result.target.name}
                    <TrustChip level={r.result.level} short simulated={r.result.simulated} />
                    {r.reverted && <Chip tone="warn">Reverted</Chip>}
                  </div>
                  <div className="s">
                    {fmtDateTime(r.createdAt)} · Level {r.result.level} · {r.result.phone.name} · {r.result.verdict === 'diagnostic' ? 'no ΔE claims' : r.result.coverageLabel}
                  </div>
                </div>
                {diag ? (
                  <div className="report-nums">
                    <div className="report-num">
                      <div className="k">Measured gamma</div>
                      <div className="v" style={{ color: 'var(--violet)' }}>
                        {diag.measuredGamma.toFixed(2)}
                      </div>
                    </div>
                    <div className="report-num">
                      <div className="k">Tone deviation</div>
                      <div className="v">{diag.maxDevPct.toFixed(1)}%</div>
                    </div>
                    <div className="report-num">
                      <div className="k">White drift</div>
                      <div className="v">{r.result.live ? `${r.result.live.driftPct.toFixed(2)}%` : '—'}</div>
                    </div>
                  </div>
                ) : (
                  <div className="report-nums">
                    <div className="report-num">
                      <div className="k">Avg ΔE after</div>
                      <div className="v" style={{ color: r.result.after ? (r.result.after.overallAvg <= 1.5 ? 'var(--ok)' : 'var(--bad)') : 'var(--text-3)' }}>
                        {r.result.after ? de2(r.result.after.overallAvg) : '—'}
                      </div>
                    </div>
                    <div className="report-num">
                      <div className="k">White ΔE</div>
                      <div className="v">{r.result.after ? de2(r.result.after.whitePointDE) : '—'}</div>
                    </div>
                    <div className="report-num">
                      <div className="k">Luminance</div>
                      <div className="v">{r.result.after ? `${r.result.after.luminanceMeasured.toFixed(1)} cd/m²` : '—'}</div>
                    </div>
                  </div>
                )}
                <Icon name="chevronRight" width={16} height={16} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
              </button>
            );
          })
        )}
      </section>

      <div className="section-title">
        <h2>Colour estimates</h2>
        <span className="hint">Level B · camera + factory-profile estimate, not a colorimeter measurement</span>
      </div>
      <section className="card list-card">
        {colourReports.length === 0 ? (
          <div className="empty">
            <strong>No colour estimates yet</strong>
            Run a colour measurement from the Colour page to estimate white point, primaries, gamut coverage and grey neutrality.
          </div>
        ) : (
          colourReports.map((rec) => {
            const r = rec.report;
            return (
              <button key={rec.id} className="report-row" onClick={() => onOpenColour(rec.id)}>
                <span className={`gate-icon ${r.trusted ? 'pass' : 'fail'}`}>
                  <Icon name={r.trusted ? 'check' : 'x'} strokeWidth={2.2} />
                </span>
                <div className="report-main">
                  <div className="t">
                    Colour estimate · xy {r.white.xy.x.toFixed(4)}, {r.white.xy.y.toFixed(4)}
                    <Chip tone="info">Level B</Chip>
                    <Chip tone={r.trusted ? 'ok' : 'bad'}>{r.trusted ? 'Validated' : 'Not validated'}</Chip>
                  </div>
                  <div className="s">{fmtDateTime(rec.createdAt)} · {r.anchor.sourceLabel}</div>
                </div>
                <div className="report-nums">
                  <div className="report-num">
                    <div className="k">White CCT</div>
                    <div className="v">{r.white.cct.toFixed(0)} K</div>
                  </div>
                  <div className="report-num">
                    <div className="k">Held-out ΔE₀₀</div>
                    <div className="v">{de2(r.validation.medianChromaDE)}</div>
                  </div>
                  <div className="report-num">
                    <div className="k">sRGB / P3</div>
                    <div className="v">
                      {((r.gamutCoverage.sRGB ?? 0) * 100).toFixed(0)}% / {((r.gamutCoverage['DCI-P3'] ?? 0) * 100).toFixed(0)}%
                    </div>
                  </div>
                </div>
                <Icon name="chevronRight" width={16} height={16} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
              </button>
            );
          })
        )}
      </section>
    </div>
  );
}
