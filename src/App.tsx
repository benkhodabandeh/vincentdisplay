import { useCallback, useEffect, useState } from 'react';
import { BRAND, CREDIT } from './core/brand';
import type { LinkStatus } from './core/live';
import type { CalibrationRecord } from './core/profile';
import type { SessionResult } from './core/session';
import type { AnchorProfile } from './core/simulator';
import { Calibrate } from './ui/calibrate';
import { Calibration } from './ui/Calibration';
import { Chip, Note } from './ui/common';
import { Displays } from './ui/displays';
import { Icon, type IconName } from './ui/icons';
import { LiveDisplays } from './ui/LiveDisplays';
import { Onboarding } from './ui/Onboarding';
import { Overview } from './ui/overview';
import { Reports } from './ui/reports';
import { Settings } from './ui/settings';
import {
  clearAnchors,
  clearColourReports,
  clearReports,
  deleteColourReport,
  deleteReport,
  loadAnchors,
  loadCalibrations,
  loadColourReports,
  loadPrefs,
  loadReports,
  persistCalibration,
  persistReport,
  saveAnchor,
  savePrefs,
  updateReport,
  type ColourReportRecord,
  type Prefs,
  type ReportRecord,
} from './ui/store';

type View = 'overview' | 'calibrate' | 'colour' | 'displays' | 'reports' | 'settings';

const NAV_HOME: { id: View; label: string; icon: IconName } = { id: 'overview', label: 'Home', icon: 'home' };
const NAV_MEASURE: Array<{ id: View; label: string; icon: IconName }> = [
  { id: 'calibrate', label: 'Tone check', icon: 'gauge' },
  { id: 'colour', label: 'Colour estimate', icon: 'target' },
];
const NAV_CALIBRATE: Array<{ id: View; label: string; icon: IconName }> = [
  { id: 'calibrate', label: 'Calibration', icon: 'target' },
];
const NAV_LIBRARY: Array<{ id: View; label: string; icon: IconName }> = [
  { id: 'displays', label: 'Displays & phone', icon: 'monitor' },
  { id: 'reports', label: 'Reports', icon: 'report' },
];

const VIEW_LABEL: Record<View, string> = {
  overview: 'Home',
  calibrate: 'Calibration',
  colour: 'Colour estimate',
  displays: 'Displays & phone',
  reports: 'Reports',
  settings: 'Settings',
};

interface Toast {
  id: number;
  msg: string;
  tone: 'ok' | 'bad' | 'info';
}

export function App() {
  const [view, setView] = useState<View>('overview');
  const [reports, setReports] = useState<ReportRecord[]>(() => loadReports());
  const [colourReports, setColourReports] = useState<ColourReportRecord[]>(() => loadColourReports());
  const [calibrations, setCalibrations] = useState<CalibrationRecord[]>(() => loadCalibrations());
  const [anchors, setAnchors] = useState<AnchorProfile[]>(() => loadAnchors());
  const [prefs, setPrefsState] = useState<Prefs>(() => loadPrefs());
  const [tutorialOpen, setTutorialOpen] = useState(() => !loadPrefs().onboarded);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [openReportId, setOpenReportId] = useState<string | null>(null);
  const [openColourId, setOpenColourId] = useState<string | null>(null);
  const [presetDisplayId, setPresetDisplayId] = useState<string | number | null>(null);
  const [link, setLink] = useState<LinkStatus | null>(null);

  const isDesktop = Boolean(window.vincent?.isDesktop);
  const live = Boolean(isDesktop && window.vincent?.live);

  useEffect(() => {
    if (!live) return;
    const api = window.vincent;
    if (!api) return;
    let alive = true;
    const tick = () => {
      void api
        .linkStatus()
        .then((s) => {
          if (alive) setLink(s);
        })
        .catch(() => {});
    };
    tick();
    const t = window.setInterval(tick, 2000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [live]);

  const notify = useCallback((msg: string, tone: 'ok' | 'bad' | 'info' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, msg, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3400);
  }, []);

  const go = (v: View) => {
    setView(v);
    document.getElementById('vd-content')?.scrollTo({ top: 0 });
  };

  const handleReport = (r: SessionResult) => {
    setReports(persistReport(r));
    notify(
      r.verdict === 'pass' ? 'Calibration passed. Report saved.' : r.verdict === 'fail' ? 'Gate failed. Report saved for review.' : 'Diagnostic report saved.',
      r.verdict === 'fail' ? 'bad' : 'ok',
    );
  };

  const handleCalibration = (r: CalibrationRecord) => setCalibrations(persistCalibration(r));

  const handleAnchor = (a: AnchorProfile) => setAnchors(saveAnchor(a));

  const handlePrefs = (p: Prefs) => {
    setPrefsState(p);
    savePrefs(p);
  };

  const finishTutorial = useCallback(() => {
    setTutorialOpen(false);
    setPrefsState((cur) => {
      if (cur.onboarded) return cur;
      const next = { ...cur, onboarded: true };
      savePrefs(next);
      return next;
    });
  }, []);

  const pickDisplay = (id: string | number) => {
    setPresetDisplayId(id);
    go('calibrate');
  };

  const reportCount = reports.length + colourReports.length;
  const connected = Boolean(link?.connected && link.hello);

  const navButton = (n: { id: View; label: string; icon: IconName }) => (
    <button
      key={n.id}
      type="button"
      className={`nav-item ${view === n.id ? 'active' : ''}`}
      onClick={() => go(n.id)}
      aria-current={view === n.id ? 'page' : undefined}
    >
      <Icon name={n.icon} />
      <span className="nav-text">{n.label}</span>
      {n.id === 'reports' && reportCount > 0 && <span className="nav-count">{reportCount}</span>}
    </button>
  );

  return (
    <div className="app">
      <a className="skip-link" href="#vd-content">
        Skip to content
      </a>

      <aside className="sidebar" aria-label="Workspace">
        <div className="brand">
          <span className="brand-name">Vincent</span>
          <span className="brand-sub">Display</span>
        </div>
        <div className="brand-tag">Display calibration workspace</div>

        <nav className="nav" aria-label="Main">
          {navButton(NAV_HOME)}
          <div className="nav-group">
            <div className="nav-label">Measure</div>
            {(live ? NAV_CALIBRATE : NAV_MEASURE).map(navButton)}
          </div>
          <div className="nav-group">
            <div className="nav-label">Workspace</div>
            {NAV_LIBRARY.map(navButton)}
          </div>
        </nav>

        <div className="sidebar-foot">
          {navButton({ id: 'settings', label: 'Settings', icon: 'settings' })}
          <div className="sidebar-credit">
            <span>v{__APP_VERSION__}</span>
            <span title={CREDIT}>{BRAND.creator}</span>
          </div>
        </div>
      </aside>

      <div className="main">
        <div className="titlebar">
          <span className="titlebar-title">
            Vincent Display <span className="titlebar-tag">{live ? 'Live' : 'Preview'}</span>
          </span>
          <div className="titlebar-right">
            {live ? (
              <button
                type="button"
                className={`connection-pill ${connected ? 'ok' : ''}`}
                onClick={() => go('displays')}
                title="Open displays and phone"
              >
                <span className="dot" aria-hidden="true" />
                <Icon name="phone" width={12} height={12} />
                <span>{connected ? `${link?.hello?.device ?? 'Phone'} connected` : 'Phone not connected'}</span>
              </button>
            ) : (
              <span className="connection-pill preview" title="Browser preview uses simulated hardware">
                <span className="dot" aria-hidden="true" />
                Preview · simulated
              </span>
            )}
            {isDesktop && window.vincent && (
              <div className="win-controls">
                <button type="button" className="win-btn" onClick={() => window.vincent?.windowAction('minimize')} aria-label="Minimize">
                  <Icon name="minimize" width={14} height={14} />
                </button>
                <button type="button" className="win-btn" onClick={() => window.vincent?.windowAction('maximize')} aria-label="Maximize">
                  <Icon name="maximize" width={13} height={13} />
                </button>
                <button type="button" className="win-btn close" onClick={() => window.vincent?.windowAction('close')} aria-label="Close">
                  <Icon name="close" width={14} height={14} />
                </button>
              </div>
            )}
          </div>
        </div>

        <main className="content" id="vd-content" tabIndex={-1} aria-label={VIEW_LABEL[view]}>
          {view === 'overview' && (
            <Overview
              reports={reports}
              colourReports={colourReports}
              anchorsCount={anchors.length}
              live={live}
              prefs={prefs}
              onPrefs={handlePrefs}
              onReplayTutorial={() => setTutorialOpen(true)}
              onStart={() => {
                setPresetDisplayId(null);
                go('calibrate');
              }}
              onOpenDisplays={() => go('displays')}
              onPickDisplay={pickDisplay}
              onOpenReport={(kind, id) => {
                if (kind === 'colour') {
                  setOpenReportId(null);
                  setOpenColourId(id);
                } else {
                  setOpenColourId(null);
                  setOpenReportId(id);
                }
                go('reports');
              }}
              onOpenReports={() => {
                setOpenReportId(null);
                setOpenColourId(null);
                go('reports');
              }}
            />
          )}
          {view === 'calibrate' &&
            (live ? (
              <Calibration
                calibrations={calibrations}
                onCalibration={handleCalibration}
                presetDisplayId={typeof presetDisplayId === 'number' ? presetDisplayId : null}
                onPresetUsed={() => setPresetDisplayId(null)}
                prefs={prefs}
                onPrefs={handlePrefs}
                notify={notify}
              />
            ) : (
              <Calibrate
                anchors={anchors}
                onAnchor={handleAnchor}
                onReport={handleReport}
                prefs={prefs}
                presetDisplayId={typeof presetDisplayId === 'string' ? presetDisplayId : null}
                onPresetUsed={() => setPresetDisplayId(null)}
                notify={notify}
              />
            ))}
          {view === 'colour' &&
            (live ? (
              <Calibration
                calibrations={calibrations}
                onCalibration={handleCalibration}
                presetDisplayId={typeof presetDisplayId === 'number' ? presetDisplayId : null}
                onPresetUsed={() => setPresetDisplayId(null)}
                prefs={prefs}
                onPrefs={handlePrefs}
                notify={notify}
              />
            ) : (
              <div className="page">
                <div className="page-head">
                  <div>
                    <div className="eyebrow">Level B · Colour estimate</div>
                    <h1 className="display">
                      Colour <em>estimate.</em>
                    </h1>
                    <p className="lede">
                      The installed Windows app measures white point, primaries, gamut coverage and grey neutrality with the phone camera, anchored to the panel's
                      factory ICC/EDID profile. Results are estimates, not colorimeter measurements.
                    </p>
                  </div>
                  <Chip tone="info">Camera + factory profile</Chip>
                </div>
                <Note tone="warn" icon="alert">
                  This browser preview uses simulated data only. Open the installed Windows app, connect the phone over Wi-Fi and place it in front of the display to
                  measure colour. Return to <button className="link-inline" onClick={() => go('calibrate')}>Tone check</button> or{' '}
                  <button className="link-inline" onClick={() => go('overview')}>Home</button> to try the simulator.
                </Note>
              </div>
            ))}
          {view === 'displays' &&
            (live ? (
              <LiveDisplays onPickDisplay={pickDisplay} />
            ) : (
              <Displays
                onPickDisplay={(id) => {
                  setPresetDisplayId(id);
                  go('calibrate');
                }}
              />
            ))}
          {view === 'reports' && (
            <Reports
              reports={reports}
              openId={openReportId}
              onOpen={(id) => {
                setOpenReportId(id);
                setOpenColourId(null);
              }}
              onRevert={(id) => setReports(updateReport(id, { reverted: true }))}
              onDelete={(id) => setReports(deleteReport(id))}
              colourReports={colourReports}
              openColourId={openColourId}
              onOpenColour={(id) => {
                setOpenColourId(id);
                setOpenReportId(null);
              }}
              onDeleteColour={(id) => setColourReports(deleteColourReport(id))}
              notify={notify}
            />
          )}
          {view === 'settings' && (
            <Settings
              prefs={prefs}
              onPrefs={handlePrefs}
              live={live}
              reportsCount={reportCount}
              anchorsCount={anchors.length}
              onClearReports={() => {
                setReports(clearReports());
                setColourReports(clearColourReports());
              }}
              onClearAnchors={() => setAnchors(clearAnchors())}
              onReplayTutorial={() => setTutorialOpen(true)}
              notify={notify}
            />
          )}
        </main>
      </div>

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone === 'info' ? '' : t.tone}`}>
            <Icon name={t.tone === 'bad' ? 'alert' : t.tone === 'ok' ? 'check' : 'sparkle'} />
            {t.msg}
          </div>
        ))}
      </div>

      {tutorialOpen && <Onboarding onDone={finishTutorial} />}
    </div>
  );
}
