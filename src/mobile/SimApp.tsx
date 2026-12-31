import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GOOD_CONDITIONS,
  activeConditions,
  type ConditionKey,
  type PreflightReport,
  type SimConditions,
} from '../core/capture';
import { VIRTUAL_PHONES } from '../core/simulator';
import { Icon, type IconName } from '../ui/icons';
import { ChecksView } from './checks';
import { DeviceView } from './device';
import { MeterView } from './meter';
import { Pill } from './ui';

type Tab = 'meter' | 'checks' | 'device';

const TABS: Array<{ id: Tab; label: string; icon: IconName }> = [
  { id: 'meter', label: 'Meter', icon: 'gauge' },
  { id: 'checks', label: 'Checks', icon: 'shield' },
  { id: 'device', label: 'Device', icon: 'phone' },
];

const SAVE_KEY = 'vincent.mobile.v1';

interface Saved {
  phoneId: string;
  conditions: SimConditions;
}

function loadSaved(): Saved {
  const fallback: Saved = { phoneId: VIRTUAL_PHONES[0].id, conditions: { ...GOOD_CONDITIONS } };
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Saved> | null;
    const phoneId = VIRTUAL_PHONES.some((p) => p.id === parsed?.phoneId) ? (parsed!.phoneId as string) : fallback.phoneId;
    const conditions: SimConditions = { ...GOOD_CONDITIONS };
    if (parsed?.conditions && typeof parsed.conditions === 'object') {
      for (const key of Object.keys(GOOD_CONDITIONS) as ConditionKey[]) {
        conditions[key] = parsed.conditions[key] === true;
      }
    }
    return { phoneId, conditions };
  } catch {
    return fallback;
  }
}

interface Toast {
  id: number;
  text: string;
  tone: 'ok' | 'bad';
}

/** Browser-preview simulator. Clearly labelled; never used on the phone. */
export function SimApp() {
  const initial = useMemo(loadSaved, []);
  const [tab, setTab] = useState<Tab>('meter');
  const [phoneId, setPhoneId] = useState(initial.phoneId);
  const [conditions, setConditions] = useState<SimConditions>(initial.conditions);
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [checkRun, setCheckRun] = useState(0);
  const [captureRun, setCaptureRun] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | null>(null);
  const contentRef = useRef<HTMLElement>(null);

  const phone = VIRTUAL_PHONES.find((p) => p.id === phoneId) ?? VIRTUAL_PHONES[0];
  const active = activeConditions(conditions);

  useEffect(() => {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ phoneId, conditions } satisfies Saved));
    } catch {
      // Storage is full or unavailable. The app keeps working in memory.
    }
  }, [phoneId, conditions]);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  const notify = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => {
    setToast({ id: Date.now(), text, tone });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  /** Any change to the camera or a test condition makes the old preflight report void. */
  const invalidate = () => {
    setReport(null);
    setCheckRun(0);
    setCaptureRun(0);
  };

  const changePhone = (id: string) => {
    if (id === phoneId) return;
    setPhoneId(id);
    invalidate();
    notify('Camera changed. Run preflight again.');
  };

  const toggleCondition = (key: ConditionKey) => {
    setConditions((c) => ({ ...c, [key]: !c[key] }));
    invalidate();
    notify('Test condition changed. Run preflight again.');
  };

  const runPreflight = () => {
    setReport(null);
    setCaptureRun(0);
    setCheckRun((n) => n + 1);
    setTab('checks');
  };

  const handleReport = useCallback((r: PreflightReport) => {
    setReport(r);
    setCheckRun(0);
  }, []);

  const startCapture = () => {
    setCaptureRun((n) => n + 1);
    setTab('meter');
  };

  return (
    <div className="m-stage">
      <div className="m-shell">
        <header className="m-top">
          <div className="m-brand">
            <b>Vincent</b>
            <span>Capture</span>
          </div>
          <Pill tone="info" pulse>
            Simulated
          </Pill>
        </header>

        {toast && (
          <div key={toast.id} className={`m-toast ${toast.tone === 'bad' ? 'bad' : ''}`} role="status">
            <Icon name={toast.tone === 'bad' ? 'alert' : 'info'} />
            {toast.text}
          </div>
        )}

        <main className="m-content" ref={contentRef}>
          {tab === 'meter' && (
            <MeterView
              key={`${phone.id}|${JSON.stringify(conditions)}`}
              phone={phone}
              conditions={conditions}
              active={active}
              report={report}
              captureToken={captureRun}
              onRunPreflight={runPreflight}
              onGoChecks={() => setTab('checks')}
              onGoDevice={() => setTab('device')}
              onStartCapture={startCapture}
              notify={notify}
            />
          )}
          {tab === 'checks' && (
            <ChecksView
              phoneId={phone.id}
              conditions={conditions}
              report={report}
              runToken={checkRun}
              onReport={handleReport}
              onRun={runPreflight}
              onGoDevice={() => setTab('device')}
            />
          )}
          {tab === 'device' && (
            <DeviceView phoneId={phone.id} conditions={conditions} onPhone={changePhone} onToggleCondition={toggleCondition} />
          )}
        </main>

        <nav className="m-nav" aria-label="Main">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
              <Icon name={t.icon} />
              {t.label}
              {t.id === 'checks' && active.length > 0 && <span className="nav-dot" />}
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
