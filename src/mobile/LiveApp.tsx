import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from '../ui/icons';
import {
  isNative,
  native,
  subscribeNative,
  waitNative,
  type LinkInfo,
  type LiveCaps,
  type LiveReading,
  type NativeEvent,
  type NativeInfo,
} from './native';
import { trustLevels } from '../core/brand';
import { PlacementArt } from '../ui/PlacementGuide';
import { CameraPreview } from './preview';
import { MobileSettings } from './MobileSettings';
import { Kv, Note, Pill, Ring, Spinner } from './ui';

type Tab = 'meter' | 'checks' | 'device' | 'settings';

const TABS: Array<{ id: Tab; label: string; icon: IconName }> = [
  { id: 'meter', label: 'Meter', icon: 'gauge' },
  { id: 'checks', label: 'Checks', icon: 'shield' },
  { id: 'device', label: 'Device', icon: 'phone' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

const CHANNEL_COLORS = ['#ff7062', '#6fd6a4', '#7aa7f5'];
const DARK_NOISE_LIMIT_PCT = 0.25;
const CHECK_PATCH = 9001;
const DARK_PATCH = 9002;

interface Row {
  kind: 'accepted' | 'error';
  atMs: number;
  text: string;
  noisePct?: number;
}

interface EndedSummary {
  accepted: number;
  errors: number;
  meanNoisePct: number;
  durationMs: number;
}

interface CheckRow {
  id: string;
  title: string;
  status: 'pass' | 'fail' | 'wait';
  summary: string;
  cause?: string;
  action?: string;
  rows?: Array<[string, string]>;
}

interface JobState {
  patchId: number;
  label: string;
  index: number;
  total: number;
  exposureMs: number;
  frames: number;
}

interface SessionState {
  total: number;
  done: number;
}

interface Toast {
  id: number;
  text: string;
  tone: 'ok' | 'bad';
}

const IDLE_CHECKS: CheckRow[] = [
  { id: 'capability', title: 'Device capability', status: 'wait', summary: 'RAW_SENSOR, MANUAL_SENSOR and hardware level' },
  { id: 'link', title: 'PC link', status: 'wait', summary: 'Wi-Fi / hotspot link to the PC app on port 8787' },
  { id: 'permission', title: 'Camera permission', status: 'wait', summary: 'Android camera access for this app' },
  { id: 'readback', title: 'Camera open and settings read-back', status: 'wait', summary: 'Requested values against the capture result' },
];

function actionFor(code: string | undefined): string {
  switch (code) {
    case 'READBACK_MISMATCH':
      return 'The camera did not keep the locked settings. Close other camera apps, keep the screen on, and run the check again.';
    case 'PERMISSION':
      return 'Allow camera access on the Meter tab, then run the checks again.';
    case 'NO_RAW_CAMERA':
      return 'This phone has no back camera with RAW and manual control. It cannot take meter readings.';
    case 'NO_RAW_SIZE':
      return 'The camera reports RAW support but offers no RAW size. Restart the phone and try again.';
    default:
      return 'Close other camera apps (or restart the phone), then run the check again.';
  }
}

function fmtMs(v: number | undefined): string {
  if (v === undefined || !Number.isFinite(v)) return '—';
  return v >= 10 ? v.toFixed(1) : v.toFixed(2);
}

function CheckDetail({ row }: { row: CheckRow }) {
  return (
    <div className="m-check-detail">
      {row.rows && (
        <div className="m-kv">
          {row.rows.map(([k, v]) => (
            <Kv key={k} label={k} value={v} />
          ))}
        </div>
      )}
      {row.cause && (
        <div className="m-cause">
          <span className="m-k">Cause</span>
          <p>{row.cause}</p>
        </div>
      )}
      {row.action && (
        <div className="m-fix">
          <span className="m-k">Next action</span>
          <p>{row.action}</p>
        </div>
      )}
    </div>
  );
}

/** Live app: real RAW camera, real Wi-Fi / hotspot link to the PC. Runs inside the Android APK. */
export function LiveApp() {
  const [tab, setTab] = useState<Tab>('meter');
  const [info, setInfo] = useState<NativeInfo | null>(null);
  const [caps, setCaps] = useState<LiveCaps>({});
  const [perm, setPerm] = useState(false);
  const [link, setLink] = useState<LinkInfo>({ listening: false, port: 8787, connected: false, addresses: [], host: '' });
  const [cam, setCam] = useState<{ state: 'closed' | 'opening' | 'ready' | 'error'; message?: string }>({ state: 'closed' });
  const [job, setJob] = useState<JobState | null>(null);
  const [session, setSession] = useState<SessionState | null>(null);
  const [lastReading, setLastReading] = useState<LiveReading | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [ended, setEnded] = useState<EndedSummary | null>(null);
  const [checks, setChecks] = useState<CheckRow[]>(IDLE_CHECKS);
  const [checksRunning, setChecksRunning] = useState(false);
  const [darkResult, setDarkResult] = useState<CheckRow | null>(null);
  const [darkRunning, setDarkRunning] = useState(false);
  const [logText, setLogText] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [placed, setPlaced] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const toastTimer = useRef<number | null>(null);
  const contentRef = useRef<HTMLElement>(null);
  const sessionRef = useRef<{ total: number; startedAt: number } | null>(null);
  const rowsRef = useRef<Row[]>([]);

  const notify = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => {
    setToast({ id: Date.now(), text, tone });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  /* ------------------------- native events ------------------------- */

  const handleEvent = useCallback(
    (e: NativeEvent) => {
      switch (e.type) {
        case 'link':
          setLink({ listening: e.listening, connected: e.connected, port: e.port, addresses: e.addresses, host: e.host });
          break;
        case 'permission': {
          const i = native.info();
          setInfo(i);
          setPerm(!!e.camera);
          setCaps(native.capabilities());
          if (!e.camera) setCam({ state: 'closed' });
          notify(e.camera ? 'Camera permission granted.' : 'Camera permission denied. Allow it in Android settings.', e.camera ? 'ok' : 'bad');
          break;
        }
        case 'open':
          if (e.ok === false) setCam({ state: 'error', message: 'The camera could not open.' });
          else setCam({ state: 'ready' });
          break;
        case 'closed':
          setCam({ state: 'closed' });
          break;
        case 'job': {
          if (e.patchId >= 9000) break;
          const s = sessionRef.current;
          if (!s || (e.total > 0 && e.total !== s.total)) {
            rowsRef.current = [];
            setRows([]);
            sessionRef.current = { total: e.total > 0 ? e.total : 0, startedAt: Date.now() };
          }
          const cur = sessionRef.current;
          setEnded(null);
          setSession({ total: cur ? cur.total : 0, done: rowsRef.current.filter((r) => r.kind === 'accepted').length });
          setJob({ patchId: e.patchId, label: e.label, index: e.index, total: e.total, exposureMs: e.exposureMs, frames: e.frames });
          setLastReading(null);
          break;
        }
        case 'reading': {
          if (e.patchId >= 9000) break;
          const s = sessionRef.current;
          const atMs = s ? Date.now() - s.startedAt : 0;
          const row: Row = {
            kind: 'accepted',
            atMs,
            text: `Patch ${e.patchId} · ${e.frames} frames at ${fmtMs(e.exposureMs)} ms · σ ${e.stdErrorPct.toFixed(2)}%`,
            noisePct: e.stdErrorPct,
          };
          rowsRef.current = [...rowsRef.current, row];
          const accepted = rowsRef.current.filter((r) => r.kind === 'accepted').length;
          setRows(rowsRef.current);
          setLastReading(e);
          setSession((cur) => (cur ? { ...cur, done: Math.min(cur.total || accepted, accepted) } : cur));
          break;
        }
        case 'error': {
          if (e.patchId !== undefined && e.patchId >= 9000) break;
          const s = sessionRef.current;
          const atMs = s ? Date.now() - s.startedAt : 0;
          const row: Row = { kind: 'error', atMs, text: `${e.message} (${e.code})` };
          rowsRef.current = [...rowsRef.current, row];
          setRows(rowsRef.current);
          notify(`${e.message} (${e.code})`, 'bad');
          break;
        }
        case 'end': {
          const acceptedRows = rowsRef.current.filter((r) => r.kind === 'accepted');
          const errorRows = rowsRef.current.filter((r) => r.kind === 'error');
          const accepted = e.readings > 0 ? e.readings : acceptedRows.length;
          const noises = acceptedRows.map((r) => r.noisePct ?? 0);
          const meanNoisePct = noises.length ? noises.reduce((a, b) => a + b, 0) / noises.length : 0;
          sessionRef.current = null;
          setJob(null);
          setSession(null);
          setLastReading(null);
          if (accepted > 0) {
            setEnded({ accepted, errors: errorRows.length, meanNoisePct, durationMs: e.durationMs || 0 });
          }
          break;
        }
        default:
          break;
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!isNative()) return;
    const refresh = () => {
      const i = native.info();
      setInfo(i);
      setPerm(!!i?.hasPermission);
      setCaps(native.capabilities());
      setLink(native.linkStatus());
    };
    refresh();
    const off = subscribeNative(handleEvent);
    native.linkStart();
    setLink(native.linkStatus());
    native.log(`UI ready · bridge ${native.info()?.bridgeVersion ?? '?'}`);
    return off;
  }, [handleEvent]);

  /* ------------------------- camera actions ------------------------- */

  const openCamera = useCallback(() => {
    if (!perm) {
      native.requestPermission();
      return;
    }
    setCam({ state: 'opening' });
    const w = waitNative((e) => (e.type === 'open' && e.ok !== false) || e.type === 'error' || e.type === 'closed', 8000);
    native.open();
    void w.then((e) => {
      if (e && e.type === 'error') {
        setCam({ state: 'error', message: `${e.message} (${e.code})` });
        notify(e.message, 'bad');
      } else if (e && e.type === 'open') {
        setCam({ state: 'ready' });
        notify('RAW camera ready.');
      } else {
        setCam({ state: 'error', message: 'The camera did not open within 8 seconds. Close other camera apps and try again.' });
        notify('The camera did not open.', 'bad');
      }
    });
  }, [perm, notify]);

  const startLink = useCallback(() => {
    native.linkStart();
    setLink(native.linkStatus());
    notify('Phone link ready on port 8787.');
  }, [notify]);

  const stopLink = useCallback(() => {
    native.linkStop();
    setLink(native.linkStatus());
    notify('Link stopped.');
  }, [notify]);

  /* ------------------------- live checks ------------------------- */

  const runChecks = useCallback(async () => {
    if (checksRunning) return;
    setChecksRunning(true);
    const out: CheckRow[] = [];
    const push = (row: CheckRow) => {
      const idx = out.findIndex((c) => c.id === row.id);
      if (idx >= 0) out[idx] = row;
      else out.push(row);
      setChecks([...out]);
    };

    const i = native.info();
    const c = native.capabilities();
    setInfo(i);
    setPerm(!!i?.hasPermission);
    setCaps(c);

    // 1. Device capability
    const rawOk = !!(c.rawSupported && c.manualSensor && c.cameraId);
    push({
      id: 'capability',
      title: 'Device capability',
      status: rawOk ? 'pass' : 'fail',
      summary: rawOk ? `RAW_SENSOR + MANUAL_SENSOR · camera ${c.cameraId} · ${c.hardwareLevel}` : 'RAW_SENSOR and MANUAL_SENSOR are not both available',
      cause: rawOk ? undefined : `RAW: ${c.rawSupported ? 'yes' : 'no'} · manual control: ${c.manualSensor ? 'yes' : 'no'} · camera: ${c.cameraId ?? 'none'}`,
      action: rawOk ? undefined : 'This phone cannot take meter readings. Use a phone whose back camera offers RAW and manual control.',
      rows: [
        ['Camera', `${c.cameraId ?? '—'} · back`],
        ['Model', `${c.manufacturer ?? ''} ${c.model ?? ''}`.trim() || '—'],
        ['Hardware level', c.hardwareLevel ?? 'UNKNOWN'],
        ['RAW', c.rawSupported ? `RAW_SENSOR · ${c.rawBitDepth || '?'}-bit · ${c.cfa ?? '?'}` : 'Not available'],
        ['Manual control', c.manualSensor ? 'MANUAL_SENSOR' : 'Missing'],
        ['RAW sizes', (c.rawSizes ?? []).join(' · ') || '—'],
        ['ISO range', c.isoRange ? `${c.isoRange[0]}–${c.isoRange[1]}` : '—'],
        ['Exposure range', c.exposureRangeMs ? `${fmtMs(c.exposureRangeMs[0])}–${fmtMs(c.exposureRangeMs[1])} ms` : '—'],
        ['Lens', c.lens ?? '—'],
        ['OS build', c.osBuild ?? '—'],
      ],
    });

    // 2. PC link
    let ls = native.linkStatus();
    if (!ls.listening) {
      native.linkStart();
      await new Promise((res) => setTimeout(res, 350));
      ls = native.linkStatus();
      setLink(ls);
    }
    const phoneAddress = ls.addresses?.[0] || ls.host || '';
    push({
      id: 'link',
      title: 'PC link',
      status: ls.listening ? 'pass' : 'fail',
      summary: ls.listening
        ? ls.connected
          ? `PC connected on port 8787${phoneAddress ? ` · phone address ${phoneAddress}` : ''}`
          : phoneAddress
            ? `Ready on ${phoneAddress}:${ls.port || 8787} · waiting for the PC`
            : `Listening on port ${ls.port || 8787} · connect this phone to Wi-Fi or turn on the hotspot`
        : 'The link is not running',
      cause: ls.listening ? undefined : 'The link server did not start on port 8787.',
      action: ls.listening ? undefined : 'Tap Start link on the Meter tab. If it still fails, close the app and open it again.',
    });

    // 3. Camera permission
    push({
      id: 'permission',
      title: 'Camera permission',
      status: i?.hasPermission ? 'pass' : 'fail',
      summary: i?.hasPermission ? 'Allowed' : 'Not granted yet',
      cause: i?.hasPermission ? undefined : 'Android blocks camera use until you allow it.',
      action: i?.hasPermission ? undefined : 'Tap "Allow camera" on the Meter tab and accept the prompt. Then run the checks again.',
    });

    // 4. Camera open and read-back
    if (!i?.hasPermission) {
      push({
        id: 'readback',
        title: 'Camera open and settings read-back',
        status: 'fail',
        summary: 'Skipped: camera permission is missing',
        cause: 'The camera cannot open without permission.',
        action: 'Allow the camera on the Meter tab, then run the checks again.',
      });
      setChecks([...out]);
      setChecksRunning(false);
      return;
    }

    push({ id: 'readback', title: 'Camera open and settings read-back', status: 'wait', summary: 'Opening the RAW camera…' });
    const openW = waitNative((e) => (e.type === 'open' && e.ok !== false) || e.type === 'error' || e.type === 'closed', 9000);
    native.open();
    const oe = await openW;
    if (!oe || oe.type === 'error' || oe.type === 'closed') {
      const code = oe && oe.type === 'error' ? oe.code : 'TIMEOUT';
      const msg = oe && oe.type === 'error' ? oe.message : 'The camera did not open within 9 seconds.';
      push({
        id: 'readback',
        title: 'Camera open and settings read-back',
        status: 'fail',
        summary: 'The RAW camera did not open',
        cause: `${msg} (${code})`,
        action: actionFor(code),
      });
    } else {
      setCam({ state: 'ready' });
      push({ id: 'readback', title: 'Camera open and settings read-back', status: 'wait', summary: 'Measuring a test patch at 20 ms…' });
      const readW = waitNative((e) => (e.type === 'reading' || e.type === 'error') && (e as { patchId?: number }).patchId === CHECK_PATCH, 20000);
      native.measure(CHECK_PATCH, 20, 2, 0.15);
      const r = await readW;
      if (r && r.type === 'reading') {
        const noise = r.noisePct ?? r.stdErrorPct;
        push({
          id: 'readback',
          title: 'Camera open and settings read-back',
          status: 'pass',
          summary: `Exposure and ISO read back and applied · noise ${noise.toFixed(3)}% of full scale`,
          rows: [
            ['Requested exposure', '20.0 ms'],
            ['Applied exposure', `${fmtMs(r.exposureMs)} ms`],
            ['Frames', String(r.frames)],
            ['Signal R / G / B', `${r.mean[0].toFixed(4)} / ${r.mean[1].toFixed(4)} / ${r.mean[2].toFixed(4)}`],
            ['Noise', `${noise.toFixed(3)}%`],
          ],
        });
      } else if (r && r.type === 'error') {
        push({
          id: 'readback',
          title: 'Camera open and settings read-back',
          status: 'fail',
          summary: 'The test measurement failed',
          cause: `${r.message} (${r.code})`,
          action: actionFor(r.code),
        });
      } else {
        push({
          id: 'readback',
          title: 'Camera open and settings read-back',
          status: 'fail',
          summary: 'No reading came back within 20 seconds',
          cause: 'The camera did not return a RAW frame in time.',
          action: 'Close other camera apps (or restart the phone), then run the checks again.',
        });
      }
    }
    setChecks([...out]);
    setChecksRunning(false);
  }, [checksRunning]);

  const runDarkCheck = useCallback(async () => {
    if (darkRunning) return;
    setDarkRunning(true);
    setDarkResult({ id: 'dark', title: 'Dark frames', status: 'wait', summary: 'Measuring 24 dark frames at 8 ms…' });
    const i = native.info();
    if (!i?.hasPermission) {
      setDarkResult({
        id: 'dark',
        title: 'Dark frames',
        status: 'fail',
        summary: 'Camera permission is missing',
        cause: 'The camera cannot open without permission.',
        action: 'Allow the camera on the Meter tab, then run the dark check again.',
      });
      setDarkRunning(false);
      return;
    }
    const openW = waitNative((e) => (e.type === 'open' && e.ok !== false) || e.type === 'error' || e.type === 'closed', 9000);
    native.open();
    const oe = await openW;
    if (!oe || oe.type === 'error' || oe.type === 'closed') {
      const code = oe && oe.type === 'error' ? oe.code : 'TIMEOUT';
      setDarkResult({
        id: 'dark',
        title: 'Dark frames',
        status: 'fail',
        summary: 'The RAW camera did not open',
        cause: `${oe && oe.type === 'error' ? oe.message : 'The camera did not open within 9 seconds.'} (${code})`,
        action: actionFor(code),
      });
      setDarkRunning(false);
      return;
    }
    setCam({ state: 'ready' });
    const readW = waitNative((e) => (e.type === 'reading' || e.type === 'error') && (e as { patchId?: number }).patchId === DARK_PATCH, 30000);
    native.measure(DARK_PATCH, 8, 24, 0.15);
    const r = await readW;
    if (r && r.type === 'reading') {
      const noise = r.noisePct ?? r.stdErrorPct;
      const ok = noise <= DARK_NOISE_LIMIT_PCT;
      setDarkResult({
        id: 'dark',
        title: 'Dark frames',
        status: ok ? 'pass' : 'fail',
        summary: `Dark noise ${noise.toFixed(3)}% of full scale · limit ${DARK_NOISE_LIMIT_PCT}%`,
        cause: ok ? undefined : `Frame-to-frame noise is ${noise.toFixed(3)}% of full scale across 24 dark frames.`,
        action: ok ? undefined : 'Cover the lens fully, keep bright light out, and run the dark check again.',
        rows: [
          ['Frames', String(r.frames)],
          ['Exposure', `${fmtMs(r.exposureMs)} ms`],
          ['Signal R / G / B', `${r.mean[0].toFixed(4)} / ${r.mean[1].toFixed(4)} / ${r.mean[2].toFixed(4)}`],
          ['Noise', `${noise.toFixed(3)}%`],
        ],
      });
    } else if (r && r.type === 'error') {
      setDarkResult({ id: 'dark', title: 'Dark frames', status: 'fail', summary: 'The dark measurement failed', cause: `${r.message} (${r.code})`, action: actionFor(r.code) });
    } else {
      setDarkResult({
        id: 'dark',
        title: 'Dark frames',
        status: 'fail',
        summary: 'No reading came back within 30 seconds',
        cause: 'The camera did not return the dark frames in time.',
        action: 'Close other camera apps and run the dark check again.',
      });
    }
    setDarkRunning(false);
  }, [darkRunning]);

  /* ------------------------- render helpers ------------------------- */

  const rawOk = !!(caps.rawSupported && caps.manualSensor && caps.cameraId);
  const phoneName = caps.phoneName || `${info?.manufacturer ?? ''} ${info?.model ?? ''}`.trim() || 'Android phone';
  const phoneAddress = link.addresses?.[0] || link.host || '';
  const linkLabel = link.connected ? 'PC connected' : link.listening ? 'Ready · waiting for PC' : 'Stopped';
  const camLabel = !perm ? 'Needs permission' : cam.state === 'ready' ? 'Ready · RAW' : cam.state === 'opening' ? 'Opening…' : cam.state === 'error' ? 'Error' : 'Starts on first measurement';
  const activeSession = !!session && !!job;
  const ready = rawOk && perm && link.connected && placed;
  const setupHint = !rawOk
    ? 'This phone’s camera cannot provide RAW readings.'
    : !perm
      ? 'Allow camera access on this phone, then connect it to the PC.'
      : !link.listening
        ? 'Start the phone link so the PC can reach this phone.'
        : !link.connected
          ? 'Keep this phone and the PC on the same Wi-Fi — or turn on this phone’s hotspot and join it from the PC. Then press “Find my phone” on the PC.'
          : !placed
            ? 'Confirm the phone is in place against the display. The PC shows the patches and solves the numbers.'
            : 'Start a session on the PC. Keep the phone still and this app open.';

  const refreshLog = () => setLogText(native.logTail(80));

  const checkFail = checks.some((c) => c.status === 'fail') || darkResult?.status === 'fail';

  return (
    <div className="m-stage">
      <div className="m-shell">
        <header className="m-top">
          <div className="m-brand">
            <b>Vincent</b>
            <span>Display</span>
          </div>
          <div className="row" style={{ gap: 6, display: 'flex' }}>
            <Pill tone={link.connected ? 'ok' : 'info'} pulse>
              {link.connected ? 'PC linked' : 'Live'}
            </Pill>
          </div>
        </header>

        {toast && (
          <div key={toast.id} className={`m-toast ${toast.tone === 'bad' ? 'bad' : ''}`} role="status">
            <Icon name={toast.tone === 'bad' ? 'alert' : 'info'} />
            {toast.text}
          </div>
        )}

        <main className="m-content" ref={contentRef}>
          {/* ============================ METER ============================ */}
          {tab === 'meter' && (
            <div className="m-page m-anim">
              <div className="m-eyebrow">Live meter</div>
              <h1 className="m-h1">
                {ready ? (
                  <>
                    Ready <em>to measure.</em>
                  </>
                ) : (
                  <>
                    Set up <em>the meter.</em>
                  </>
                )}
              </h1>
              <p className="m-lede">{setupHint}</p>

              {!rawOk && (
                <div className="m-note bad" style={{ marginTop: 0, marginBottom: 12 }}>
                  <Icon name="alert" />
                  <div>
                    <b>This camera cannot take meter readings.</b> It needs RAW_SENSOR and MANUAL_SENSOR. RAW: {caps.rawSupported ? 'yes' : 'no'} · manual
                    control: {caps.manualSensor ? 'yes' : 'no'} · camera: {caps.cameraId ?? 'none'}.
                  </div>
                </div>
              )}

              <div className="m-card">
                <div className="m-kv">
                  <Kv label="PC link" value={linkLabel} tone={link.listening ? 'good' : 'bad'} />
                  <Kv
                    label="Camera"
                    value={camLabel}
                    tone={!perm ? 'bad' : cam.state === 'error' ? 'bad' : cam.state === 'ready' ? 'good' : undefined}
                  />
                  <Kv label="Placement" value={placed ? 'Confirmed' : 'Not confirmed'} tone={placed ? 'good' : undefined} />
                </div>
                {cam.state === 'error' && cam.message && (
                  <div className="m-cause">
                    <span className="m-k">Cause</span>
                    <p>{cam.message}</p>
                  </div>
                )}
                {(!perm || cam.state !== 'ready' || !link.listening) && (
                  <div className="m-status-actions">
                    {!perm && (
                      <button type="button" className="m-btn primary" onClick={() => native.requestPermission()}>
                        <Icon name="shield" /> Allow camera
                      </button>
                    )}
                    {perm && cam.state !== 'ready' && (
                      <button type="button" className="m-btn subtle" onClick={openCamera} disabled={cam.state === 'opening'}>
                        {cam.state === 'opening' ? <Spinner size={14} /> : <Icon name="play" />}
                        {cam.state === 'opening' ? 'Opening camera...' : 'Open camera'}
                      </button>
                    )}
                    {!link.listening && (
                      <button type="button" className="m-btn primary" onClick={startLink}>
                        <Icon name="play" /> Start link
                      </button>
                    )}
                  </div>
                )}
                {link.listening && (
                  <>
                    <div className="m-status-foot">
                      <span>
                        {phoneAddress ? `Phone address ${phoneAddress}:${link.port}` : `Listening on port ${link.port} · not on Wi-Fi yet`}
                      </span>
                      <button type="button" className="m-textbtn" onClick={stopLink}>
                        Stop link
                      </button>
                    </div>
                    {!link.connected && (
                      <p className="m-flow-text" style={{ marginTop: 10, marginBottom: 0 }}>
                        {phoneAddress
                          ? 'The PC finds this phone automatically when both are on the same Wi-Fi network (or the PC joins this phone’s hotspot). If it asks for an address, type the phone address above.'
                          : 'Connect this phone to Wi-Fi, or turn on the mobile hotspot and join it from the PC, so the PC can find this phone.'}
                      </p>
                    )}
                  </>
                )}
              </div>

              {activeSession && session && job ? (
                <>
                  <div className="m-sec">
                    <h2>PC session</h2>
                    <span>Running</span>
                  </div>
                  <div className="m-card">
                    <div className="m-flow-head">
                      <div>
                        <div className="m-k">Measuring patch</div>
                        <div className="m-flow-title">{job.label || `Patch ${job.patchId}`}</div>
                      </div>
                      <Ring value={session.done} total={Math.max(1, session.total)} tone="gold" />
                    </div>
                    <div className="m-progress" role="progressbar" aria-valuemin={0} aria-valuemax={session.total} aria-valuenow={session.done}>
                      <i style={{ width: `${Math.min(100, (session.done / Math.max(1, session.total)) * 100)}%` }} />
                    </div>
                    {lastReading ? (
                      <>
                        <div className="m-k" style={{ marginTop: 14 }}>
                          RAW signal · black level removed
                        </div>
                        <div className="m-bars">
                          {(['R', 'G', 'B'] as const).map((ch, i) => (
                            <div key={ch} className="m-bar-row">
                              <b style={{ color: CHANNEL_COLORS[i] }}>{ch}</b>
                              <i>
                                <em
                                  style={{
                                    width: `${Math.min(100, Math.max(0, lastReading.mean[i]) * 100)}%`,
                                    background: CHANNEL_COLORS[i],
                                  }}
                                />
                              </i>
                              <span>{lastReading.mean[i].toFixed(4)}</span>
                            </div>
                          ))}
                        </div>
                        <div className="m-raw-foot">
                          <span>
                            <i>frames</i>
                            {lastReading.frames}
                          </span>
                          <span>
                            <i>exp</i>
                            {fmtMs(lastReading.exposureMs)} ms
                          </span>
                          <span>
                            <i>σ</i>
                            {lastReading.stdErrorPct.toFixed(2)}%
                          </span>
                          <span>
                            <i>temp</i>
                            {lastReading.temperatureC >= 0 ? `${lastReading.temperatureC.toFixed(1)} °C` : '—'}
                          </span>
                        </div>
                        {lastReading.flags.length > 0 && (
                          <div className="m-flag">Flags: {lastReading.flags.join(', ')}. The PC decides whether the reading counts.</div>
                        )}
                      </>
                    ) : (
                      <div className="m-idle" style={{ marginTop: 14, marginBottom: 0 }}>
                        <Spinner size={13} /> Reading {job.frames} RAW frames at {fmtMs(job.exposureMs)} ms. Hold the phone still.
                      </div>
                    )}
                  </div>

                  {rows.length > 0 && (
                    <div className="m-card" style={{ marginTop: 12 }}>
                      <div className="m-k">
                        Readings this session · {rows.filter((r) => r.kind === 'accepted').length}
                        {session.total > 0 ? `/${session.total}` : ''}
                      </div>
                      <ul className="m-log">
                        {rows
                          .slice(-10)
                          .reverse()
                          .map((l, i) => (
                            <li key={`${l.atMs}-${i}`} className={l.kind}>
                              <b>{String(Math.round(l.atMs / 100) / 10).padStart(5, '0')}s</b>
                              <span>{l.text}</span>
                            </li>
                          ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : !activeSession && ended ? (
                <>
                  <div className="m-sec">
                    <h2>PC session</h2>
                    <span>Finished</span>
                  </div>
                  <div className="m-card">
                    <div className="m-flow-head">
                      <div>
                        <div className="m-k">Session finished</div>
                        <div className="m-flow-title">Sent to the PC.</div>
                      </div>
                      <Ring value={ended.accepted} total={Math.max(1, ended.accepted + ended.errors)} tone="ok" />
                    </div>
                    <p className="m-flow-text">
                      {ended.accepted} reading{ended.accepted === 1 ? '' : 's'} reached the PC in {(ended.durationMs / 1000).toFixed(1)} s. The PC computes the
                      result; the phone never estimates colour.
                    </p>
                    <div className="m-kv">
                      <Kv label="Readings accepted" value={String(ended.accepted)} />
                      <Kv label="Mean noise" value={`${ended.meanNoisePct.toFixed(2)}%`} />
                      <Kv label="Errors" value={String(ended.errors)} tone={ended.errors > 0 ? 'bad' : 'good'} />
                    </div>
                    <div className="m-status-actions">
                      <button type="button" className="m-btn primary" onClick={() => setEnded(null)}>
                        <Icon name="check" /> Done
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="m-sec">
                    <h2>Place the phone</h2>
                    <span>{placed ? 'Confirmed' : 'Before you start'}</span>
                  </div>
                  <div className="m-card">
                    {placed ? (
                      <div className="m-place-done">
                        <span className="m-place-check">
                          <Icon name="check" />
                        </span>
                        <div>
                          <b>Phone in place.</b>
                          <span>Keep it still until the PC finishes the session.</span>
                        </div>
                        <button type="button" className="m-btn small subtle m-inline-btn" onClick={() => setPlaced(false)}>
                          Change
                        </button>
                      </div>
                    ) : (
                      <>
                        <p className="m-body">Aim the back camera at the centre of the display, 5–15 cm away, in a dark room.</p>
                        <button
                          type="button"
                          className="m-btn primary"
                          onClick={() => {
                            setPlaced(true);
                            notify('Placement confirmed. Keep the phone still.');
                          }}
                        >
                          <Icon name="check" /> The phone is in place
                        </button>
                      </>
                    )}
                    <details className="m-details">
                      <summary>How to place it</summary>
                      <PlacementArt />
                      <ol className="m-steps">
                        <li>
                          Aim the <b>back camera</b> straight at the <b>centre of the display</b>, 5–15 cm away.
                        </li>
                        <li>Turn the phone screen away and darken the room. Remove glare.</li>
                        <li>Use a stand or a steady hand so the phone does not move.</li>
                        <li>Keep this app open until the PC finishes.</li>
                      </ol>
                    </details>
                    <details className="m-details" onToggle={(e) => setShowPreview(e.currentTarget.open)}>
                      <summary>Camera preview</summary>
                      {showPreview ? (
                        <CameraPreview perm={perm} onNeedPermission={() => native.requestPermission()} paused={activeSession} />
                      ) : (
                        <p className="m-body">Open to use the framing preview. Confirm placement above to continue.</p>
                      )}
                    </details>
                  </div>

                  <div className="m-sec">
                    <h2>PC session</h2>
                    <span>{link.connected ? 'Ready' : 'Waiting'}</span>
                  </div>
                  <div className="m-card">
                    <div className="m-flow-head">
                      <div>
                        <div className="m-k">Idle</div>
                        <div className="m-flow-title">{link.connected ? 'Waiting for the first patch.' : 'Waiting for the PC.'}</div>
                      </div>
                      <Ring value={link.connected ? 1 : 0} total={1} tone={link.connected ? 'ok' : 'gold'} />
                    </div>
                    {link.connected ? (
                      <p className="m-flow-text">
                        Start a calibration on the PC. The app measures each patch the PC asks for.
                      </p>
                    ) : (
                      <ol className="m-steps m-steps-plain">
                        <li>Keep this phone and the PC on the same Wi-Fi — or turn on this phone’s hotspot and join it from the PC.</li>
                        <li>Keep this app open on this screen. No cable or phone settings are needed.</li>
                        <li>On the PC, open Vincent Display and press “Find my phone”.</li>
                      </ol>
                    )}
                    <div className="m-status-foot">
                      <span>Keep this app open and the phone still.</span>
                      <button type="button" className="m-textbtn" onClick={() => setTab('checks')}>
                        Run meter checks
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ============================ CHECKS ============================ */}
          {tab === 'checks' && (
            <div className="m-page m-anim">
              <div className="m-eyebrow">Live checks</div>
              <h1 className="m-h1">
                Check the <em>meter.</em>
              </h1>
              <p className="m-lede">Run before a session. A failed check names the cause and the next action.</p>

              <button type="button" className="m-btn primary" onClick={() => void runChecks()} disabled={checksRunning}>
                {checksRunning ? (
                  <>
                    <Spinner /> Running checks...
                  </>
                ) : (
                  <>
                    <Icon name="shield" /> Run checks
                  </>
                )}
              </button>

              <div className="m-checks">
                {checks.map((c) => (
                  <div key={c.id} className={`m-check ${c.status === 'pass' ? 'pass' : c.status === 'fail' ? 'fail' : ''} open m-anim`}>
                    <div className="m-check-head">
                      <span className="m-state">
                        {c.status === 'pass' ? (
                          <Icon name="check" strokeWidth={2.4} />
                        ) : c.status === 'fail' ? (
                          <Icon name="x" strokeWidth={2.4} />
                        ) : checksRunning ? (
                          <Spinner size={14} />
                        ) : (
                          <span className="m-wait-dot" aria-hidden="true" />
                        )}
                      </span>
                      <span className="m-check-body">
                        <span className="m-check-title">{c.title}</span>
                        <span className="m-check-sum">{c.summary}</span>
                      </span>
                    </div>
                    {(c.rows || c.cause || c.action) &&
                      (c.status === 'fail' ? (
                        <CheckDetail row={c} />
                      ) : (
                        <details className="m-check-more">
                          <summary>Details</summary>
                          <CheckDetail row={c} />
                        </details>
                      ))}
                  </div>
                ))}
              </div>

              <div className="m-sec">
                <h2>Dark frames</h2>
                <span>Cover the lens</span>
              </div>
              <div className="m-card">
                <p className="m-flow-text" style={{ marginTop: 0 }}>
                  Cover the camera completely with your hand or a dark cloth. Then measure 24 dark frames to check the noise floor.
                </p>
                <button className="m-btn subtle" onClick={() => void runDarkCheck()} disabled={darkRunning}>
                  {darkRunning ? (
                    <>
                      <Spinner size={13} /> Measuring...
                    </>
                  ) : (
                    <>
                      <Icon name="shield" /> Measure dark frames
                    </>
                  )}
                </button>
                {darkResult && (
                  <div className={`m-note ${darkResult.status === 'fail' ? 'bad' : ''}`} style={{ marginTop: 12 }}>
                    <Icon name={darkResult.status === 'fail' ? 'alert' : darkResult.status === 'pass' ? 'check' : 'info'} />
                    <div>
                      <b>{darkResult.summary}</b>
                      {darkResult.cause && (
                        <>
                          <br />
                          Cause: {darkResult.cause}
                        </>
                      )}
                      {darkResult.action && (
                        <>
                          <br />
                          Next action: {darkResult.action}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <Note tone="warn" icon="alert">
                Do not run checks while the PC is measuring.
              </Note>
            </div>
          )}

          {/* ============================ DEVICE ============================ */}
          {tab === 'device' && (
            <div className="m-page m-anim">
              <div className="m-eyebrow">Device</div>
              <h1 className="m-h1">
                Meter <em>details.</em>
              </h1>
              <p className="m-lede">The back camera captures RAW with every setting locked. The PC decides what the numbers may claim.</p>

              <div className="m-sec">
                <h2>Capability report</h2>
                <span>{rawOk ? 'Eligible' : 'Rejected'}</span>
              </div>
              <div className="m-card">
                <div className="m-kv">
                  <Kv label="Camera" value={`${caps.cameraId ?? '—'} · back`} />
                  <Kv label="Model" value={phoneName} />
                  <Kv label="OS build" value={caps.osBuild ?? '—'} />
                  <Kv
                    label="RAW capture"
                    value={caps.rawSupported ? `RAW_SENSOR · ${caps.rawBitDepth ?? '?'}-bit · ${caps.cfa ?? '?'}` : 'Not available'}
                    tone={caps.rawSupported ? 'good' : 'bad'}
                  />
                  <Kv label="Manual control" value={caps.manualSensor ? 'MANUAL_SENSOR' : 'Missing'} tone={caps.manualSensor ? 'good' : 'bad'} />
                  <Kv label="Hardware level" value={caps.hardwareLevel ?? 'UNKNOWN'} />
                  <Kv label="RAW sizes" value={(caps.rawSizes ?? []).join(' · ') || '—'} />
                  <Kv label="ISO range" value={caps.isoRange ? `${caps.isoRange[0]}–${caps.isoRange[1]}` : '—'} />
                  <Kv label="Exposure range" value={caps.exposureRangeMs ? `${fmtMs(caps.exposureRangeMs[0])}–${fmtMs(caps.exposureRangeMs[1])} ms` : '—'} />
                  <Kv label="Lens" value={caps.lens ?? '—'} />
                  <Kv label="Optical stabilisation" value={caps.ois ? 'Yes · locked off' : 'Not present'} />
                  <Kv label="Flash" value={caps.flashPresent ? 'Present · forced off' : 'Not present'} />
                  <Kv label="Active array" value={caps.activeArray ?? '—'} />
                </div>
                {!rawOk && (
                  <div className="m-cause">
                    <span className="m-k">Cause</span>
                    <p>This camera does not offer RAW_SENSOR and MANUAL_SENSOR. A JPEG or YUV reading cannot be calibrated.</p>
                  </div>
                )}
                <div className="m-note">
                  <Icon name="info" />
                  <div>A phone without RAW and manual sensor control is rejected before any reading is taken.</div>
                </div>
              </div>

              <div className="m-sec">
                <h2>Link and log</h2>
                <span>Diagnostics</span>
              </div>
              <div className="m-card">
                <div className="m-kv">
                  <Kv
                    label="Link"
                    value={`${linkLabel} · ${phoneAddress ? `${phoneAddress}:${link.port}` : `port ${link.port}`}`}
                    tone={link.listening ? 'good' : 'bad'}
                  />
                  <Kv label="Camera state" value={camLabel} />
                  <Kv label="Bridge version" value={info?.bridgeVersion ?? '—'} />
                  <Kv label="Android" value={`SDK ${info?.sdk ?? '—'}`} />
                  <Kv label="Log file" value={<span style={{ wordBreak: 'break-all' }}>{info?.logPath ?? '—'}</span>} />
                </div>
                <div className="m-cap-actions">
                  <button className="m-btn subtle small" onClick={refreshLog}>
                    <Icon name="refresh" /> Show recent log
                  </button>
                </div>
                {logText !== null && (
                  <pre
                    style={{
                      marginTop: 12,
                      padding: 12,
                      borderRadius: 12,
                      background: 'rgba(0,0,0,0.35)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      fontSize: 10.5,
                      lineHeight: 1.5,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-all',
                      maxHeight: 260,
                      overflow: 'auto',
                      fontFamily: 'JetBrains Mono Variable, monospace',
                      color: 'var(--text-2)',
                    }}
                  >
                    {logText || 'The log is empty.'}
                  </pre>
                )}
              </div>

              <div className="m-sec">
                <h2>Trust levels</h2>
                <span>Set by the PC anchor</span>
              </div>
              <div className="m-card">
                <p className="m-flow-text" style={{ marginTop: 0 }}>
                  The phone sends RAW camera signal and patch IDs. The PC sets the trust level from the anchor. The phone never claims colour accuracy.
                </p>
                {trustLevels(true).map((t) => (
                  <div key={t.letter} className="m-trust-row">
                    <span className={`m-letter ${t.letter === 'A' ? '' : t.letter.toLowerCase()}`}>{t.letter}</span>
                    <div className="m-trust-text">
                      <b>{t.title}</b>
                      <span>{t.text}</span>
                    </div>
                  </div>
                ))}
              </div>

            </div>
          )}

          {/* ============================ SETTINGS ============================ */}
          {tab === 'settings' && <MobileSettings live />}
        </main>

        <nav className="m-nav" aria-label="Main">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
              <Icon name={t.icon} />
              {t.label}
              {t.id === 'checks' && checkFail && <span className="nav-dot" />}
            </button>
          ))}
        </nav>
      </div>
    </div>
  );
}
