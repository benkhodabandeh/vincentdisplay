// Vincent Display — Electron main process (Windows desktop shell, live phone link).
//
// Live flow: the phone app listens on all interfaces on port 8787. The PC and
// the phone must be on the same Wi-Fi network, or the PC must be connected to
// the phone's mobile hotspot. The PC finds the phone automatically (UDP
// discovery probe on port 8788, with a local subnet scan as fallback), connects
// over TCP, shows patches full screen on the chosen display, asks the phone to
// measure each patch, and returns the reading to the UI by patch ID. No USB
// cable and no phone settings are needed.
// Everything is written to a log file: <userData>/logs/vincent.log
const { app, BrowserWindow, ipcMain, shell, screen, powerSaveBlocker, net: electronNet } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const dgram = require('dgram');
const os = require('os');
const { execFile, execFileSync } = require('child_process');

// Patches must reach the display as plain sRGB values: no ICC conversion on the way.
app.commandLine.appendSwitch('force-color-profile', 'srgb');

const LINK_PORT = 8787;
const DISCOVERY_PORT = 8788;
const DISCOVERY_MAGIC = 'vincent-discover';
const REPO_URL = 'https://github.com/benkhodabandeh/vincentdisplay';
const RELEASES_API = 'https://api.github.com/repos/benkhodabandeh/vincentdisplay/releases/latest';
const RELEASES_PAGE = `${REPO_URL}/releases`;
let win = null;
let patchWin = null;
let lastPatch = { r: 0, g: 0, b: 0 };
let patchPowerBlocker = null;
function startPatchPowerBlocker() {
  // Keep the PC awake while patches are shown: a sleeping panel emits no light
  // and the phone would read zeros. On Windows 'prevent-display-sleep' sets
  // ES_DISPLAY_REQUIRED and ES_SYSTEM_REQUIRED, so neither the display nor the
  // system sleeps during the measurement.
  try {
    if (patchPowerBlocker == null || !powerSaveBlocker.isStarted(patchPowerBlocker)) {
      patchPowerBlocker = powerSaveBlocker.start('prevent-display-sleep');
      log('Power', `display and system sleep blocked for the session (blocker ${patchPowerBlocker})`);
    }
  } catch (e) {
    log('Power', `could not block sleep during the session: ${e.message}`);
  }
}
function stopPatchPowerBlocker() {
  try {
    if (patchPowerBlocker != null && powerSaveBlocker.isStarted(patchPowerBlocker)) {
      powerSaveBlocker.stop(patchPowerBlocker);
      log('Power', 'display and system sleep unblocked');
    }
  } catch (_e) { /* ignore */ }
  patchPowerBlocker = null;
}

/* ------------------------------------------------------------------ */
/* Log file                                                            */
/* ------------------------------------------------------------------ */

function logDir() {
  return path.join(app.getPath('userData'), 'logs');
}
function logFile() {
  return path.join(logDir(), 'vincent.log');
}
function log(tag, msg) {
  const line = `${new Date().toISOString()} [${tag}] ${msg}`;
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    const f = logFile();
    try {
      if (fs.existsSync(f) && fs.statSync(f).size > 2_000_000) fs.renameSync(f, path.join(logDir(), 'vincent.prev.log'));
    } catch (_e) {}
    fs.appendFileSync(f, line + '\n');
  } catch (_e) {}
  // Never let console output throw: this function is called from the
  // uncaughtException handler, where a broken stdout pipe would otherwise
  // trigger an endless cascade of EPIPE errors.
  try {
    if (process.stdout && !process.stdout.destroyed && process.stdout.writable) console.log(line);
  } catch (_e) {}
}
process.on('uncaughtException', (err) => log('Error', `uncaught: ${(err && err.stack) || err}`));
process.on('unhandledRejection', (err) => log('Error', `unhandled: ${(err && err.stack) || err}`));

/* ------------------------------------------------------------------ */
/* Phone link (TCP client to the phone app)                            */
/* ------------------------------------------------------------------ */

const link = { sock: null, connected: false, hello: null, buffer: '', pending: new Map(), host: null, lastHost: null };
// A single phone reply is well under 64 KiB. A peer that never sends a newline
// must not be able to grow the PC's buffer without bound.
const MAX_LINK_BUFFER_CHARS = 64 * 1024;
let connectWaiter = null;

function linkStatus() {
  return {
    connected: !!(link.connected && link.sock && !link.sock.destroyed),
    hello: link.hello,
    port: LINK_PORT,
    host: link.connected ? link.host : link.lastHost || null,
    logFile: logFile(),
  };
}

function settleConnect(result) {
  if (connectWaiter) {
    const w = connectWaiter;
    connectWaiter = null;
    w(result);
  }
}

function failPending(reason) {
  for (const [k, p] of link.pending) {
    clearTimeout(p.timer);
    p.resolve({
      type: 'error',
      patchId: typeof p.patchId === 'number' ? p.patchId : typeof k === 'number' ? k : -1,
      requestId: p.requestId,
      code: 'DISCONNECTED',
      message: reason || 'The phone link closed.',
    });
  }
  link.pending.clear();
}

function onPhoneLine(line) {
  log('Link', `phone -> PC: ${line.length > 500 ? line.slice(0, 500) + '…' : line}`);
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (_e) {
    log('Link', 'bad JSON from phone');
    return;
  }
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'hello') {
    link.hello = msg;
    settleConnect({ ok: true, hello: msg, host: link.host || undefined });
    return;
  }
  if (msg.type === 'reading' || msg.type === 'error') {
    // Each measure attempt has its own requestId. A reply must echo that exact
    // ID: a late reply from an earlier attempt, a reply without an ID, or a
    // bare patchId match can never resolve the current request.
    if (typeof msg.requestId !== 'string' || msg.requestId.length === 0) {
      log('Link', `discarded a ${msg.type} without a requestId (patchId ${String(msg.patchId)})`);
      return;
    }
    const p = link.pending.get(msg.requestId);
    if (p && p.requestId === msg.requestId) {
      link.pending.delete(msg.requestId);
      clearTimeout(p.timer);
      p.resolve(msg);
    } else {
      log('Link', `discarded a ${msg.type} for unknown or stale requestId ${msg.requestId}`);
    }
    return;
  }
  if (msg.type === 'end') {
    const p = link.pending.get('end');
    if (p) {
      if (typeof msg.requestId !== 'string' || msg.requestId !== p.requestId) {
        log('Link', 'discarded an end reply without the matching requestId');
        return;
      }
      link.pending.delete('end');
      clearTimeout(p.timer);
      p.resolve({ ok: msg.ok === true });
    }
  }
}

function dropSocket(reason) {
  const s = link.sock;
  link.sock = null;
  link.connected = false;
  link.hello = null;
  link.host = null;
  if (s) {
    try {
      s.destroy();
    } catch (_e) {}
  }
  failPending(reason);
  settleConnect({ ok: false, error: reason || 'The phone link closed.' });
}

function normalizeHost(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/.*$/, '');
  // Accept "192.168.1.23" and "192.168.1.23:8787"; the port is always LINK_PORT.
  const colon = s.indexOf(':');
  if (colon >= 0) s = s.slice(0, colon);
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(s)) return '';
  return s;
}

function connectPhone(hostArg, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const host = normalizeHost(hostArg) || link.lastHost || '';
    if (!host) {
      resolve({
        ok: false,
        error: 'No phone address yet. Press "Find my phone" so the PC can find it on your Wi-Fi network or phone hotspot.',
      });
      return;
    }
    if (link.connected && link.hello && link.host === host) {
      resolve({ ok: true, hello: link.hello, host });
      return;
    }
    dropSocket('Reconnecting to the phone.');
    const sock = net.createConnection({ host, port: LINK_PORT });
    link.sock = sock;
    link.buffer = '';
    let done = false;
    let timer = null;
    const finish = (r) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (connectWaiter === finish) connectWaiter = null;
      resolve(r);
    };
    connectWaiter = finish;
    timer = setTimeout(() => {
      // Do not leave a live connecting socket behind: it could connect later and
      // change the link state after this attempt was already reported as failed.
      if (link.sock === sock) {
        link.sock = null;
        link.connected = false;
        link.hello = null;
        link.host = null;
      }
      try {
        sock.destroy();
      } catch (_e) {}
      finish({
        ok: false,
        error: `The phone at ${host} did not answer. Keep the Vincent app open on the phone, make sure both are on the same Wi-Fi network (or this PC is connected to the phone's hotspot), then press "Find my phone" again.`,
      });
    }, timeoutMs);
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      // The timeout or a reconnect may already have replaced this socket.
      if (link.sock !== sock) {
        try {
          sock.destroy();
        } catch (_e) {}
        return;
      }
      link.connected = true;
      link.hello = null;
      link.host = host;
      link.lastHost = host;
      log('Link', `TCP connected to ${host}:${LINK_PORT}`);
    });
    sock.on('data', (chunk) => {
      // A replaced or timed-out socket must never touch the current link state.
      if (link.sock !== sock) return;
      link.buffer += chunk;
      if (link.buffer.length > MAX_LINK_BUFFER_CHARS) {
        log('Link', `phone sent more than ${MAX_LINK_BUFFER_CHARS} characters without a newline; dropping the link`);
        dropSocket('The phone sent an oversized message.');
        return;
      }
      let i;
      while ((i = link.buffer.indexOf('\n')) >= 0) {
        const line = link.buffer.slice(0, i).trim();
        link.buffer = link.buffer.slice(i + 1);
        if (line) {
          try {
            onPhoneLine(line);
          } catch (e) {
            log('Link', `line handler failed: ${e.message}`);
          }
        }
      }
      if (link.hello && link.host) finish({ ok: true, hello: link.hello, host: link.host });
    });
    sock.on('error', (err) => {
      log('Link', `socket error to ${host}: ${err.message}`);
      finish({
        ok: false,
        error: `Could not reach the phone at ${host} (${err.code || err.message}). Make sure the Vincent app is open on the phone and that the phone and this PC are on the same Wi-Fi network — or that this PC is connected to the phone's mobile hotspot.`,
      });
    });
    sock.on('close', () => {
      // Only the current socket may fail pending requests and clear the link.
      // An old socket closing after a reconnect must be ignored.
      const current = link.sock === sock;
      if (current) {
        link.connected = false;
        link.hello = null;
        link.sock = null;
        link.host = null;
        failPending('The phone link closed.');
      }
      log('Link', current ? 'TCP closed' : 'stale TCP socket closed (ignored)');
      finish({ ok: false, error: 'The connection closed before the phone answered.' });
    });
  });
}

function measureRequest(msg) {
  return new Promise((resolve) => {
    if (!link.connected || !link.sock || link.sock.destroyed) {
      resolve({ type: 'error', patchId: msg && msg.patchId, code: 'NOT_CONNECTED', message: 'The phone is not connected.' });
      return;
    }
    if (!msg || typeof msg.patchId !== 'number' || !Number.isInteger(msg.patchId) || msg.patchId < 0) {
      resolve({ type: 'error', patchId: -1, code: 'BAD_COMMAND', message: 'The measure command has no valid patch ID.' });
      return;
    }
    if (typeof msg.requestId !== 'string' || msg.requestId.length === 0) {
      resolve({ type: 'error', patchId: msg.patchId, code: 'BAD_COMMAND', message: 'The measure command has no request ID.' });
      return;
    }
    const patchId = msg.patchId;
    const key = msg.requestId;
    if (link.pending.has(key)) {
      resolve({ type: 'error', patchId, requestId: msg.requestId, code: 'BUSY', message: 'The previous measurement is still running.' });
      return;
    }
    const timer = setTimeout(() => {
      link.pending.delete(key);
      log('Link', `timeout waiting for patch ${patchId}`);
      resolve({ type: 'error', patchId, requestId: msg.requestId, code: 'TIMEOUT', message: 'The phone did not answer within 25 s.' });
    }, 25000);
    link.pending.set(key, { resolve, timer, patchId, requestId: msg.requestId });
    const line = `${JSON.stringify(msg)}\n`;
    log('Link', `PC -> phone: ${line.trim()}`);
    try {
      link.sock.write(line);
    } catch (e) {
      link.pending.delete(key);
      clearTimeout(timer);
      resolve({
        type: 'error',
        patchId,
        requestId: msg.requestId,
        code: 'DISCONNECTED',
        message: `The measurement could not be sent to the phone: ${e.message}`,
      });
    }
  });
}

let endSeq = 0;

function endRequest() {
  return new Promise((resolve) => {
    if (!link.connected || !link.sock || link.sock.destroyed) {
      resolve({ ok: true });
      return;
    }
    const requestId = `end-${Date.now().toString(36)}-${++endSeq}`;
    if (link.pending.has('end')) {
      resolve({ ok: false });
      return;
    }
    const timer = setTimeout(() => {
      link.pending.delete('end');
      resolve({ ok: false });
    }, 5000);
    link.pending.set('end', { resolve: (msg) => resolve({ ok: !!msg && msg.ok === true }), timer, requestId });
    const line = `${JSON.stringify({ type: 'end', requestId })}\n`;
    log('Link', `PC -> phone: ${line.trim()}`);
    try {
      link.sock.write(line);
    } catch (e) {
      link.pending.delete('end');
      clearTimeout(timer);
      log('Link', `could not send end request: ${e.message}`);
      resolve({ ok: false });
    }
  });
}

/* ------------------------------------------------------------------ */
/* Wi-Fi / hotspot link discovery (no cable, no phone settings)       */
/* ------------------------------------------------------------------ */

function localNetworkInfo() {
  const broadcasts = new Set(['255.255.255.255']);
  const subnets = [];
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const ni of list || []) {
        if (ni.family !== 'IPv4' || ni.internal || !ni.address || !ni.netmask) continue;
        const ip = ipv4ToInt(ni.address);
        const mask = ipv4ToInt(ni.netmask);
        if (ip === null || mask === null) continue;
        const bcast = (ip | (~mask >>> 0)) >>> 0;
        broadcasts.add(intToIpv4(bcast));
        // Home Wi-Fi and phone hotspots are /24 or larger. Scan the local /24.
        const parts = ni.address.split('.');
        const base = parts.slice(0, 3).join('.');
        subnets.push({ base, self: ni.address });
      }
    }
  } catch (_e) {}
  return { broadcasts: [...broadcasts], subnets };
}

function ipv4ToInt(ip) {
  const parts = String(ip).split('.').map((x) => Number(x));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function intToIpv4(n) {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function isPrivateIpv4(ip) {
  const parts = String(ip).split('.').map((x) => Number(x));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
}

/** One quick handshake on a temporary socket, to test whether a host is a Vincent phone. */
function probeHello(host, timeoutMs = 700) {
  return new Promise((resolve) => {
    let done = false;
    let buf = '';
    let sock;
    let timer = null;
    const finish = (hello) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try {
        sock?.destroy();
      } catch (_e) {}
      resolve(hello);
    };
    try {
      sock = net.createConnection({ host, port: LINK_PORT });
    } catch (_e) {
      resolve(null);
      return;
    }
    timer = setTimeout(() => finish(null), timeoutMs);
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_LINK_BUFFER_CHARS) {
        finish(null);
        return;
      }
      const i = buf.indexOf('\n');
      if (i < 0) return;
      try {
        const msg = JSON.parse(buf.slice(0, i));
        finish(msg && msg.type === 'hello' && msg.ok === true ? msg : null);
      } catch (_e) {
        finish(null);
      }
    });
    sock.on('error', () => finish(null));
    sock.on('close', () => finish(null));
  });
}

/** Ask every local broadcast address for phones on UDP 8788. */
function discoverByUdp(timeoutMs = 1800) {
  return new Promise((resolve) => {
    let sock;
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch (_e) {
      resolve([]);
      return;
    }
    const found = new Map();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try {
        sock.close();
      } catch (_e) {}
      resolve([...found.values()]);
    };
    const timer = setTimeout(finish, timeoutMs);
    sock.on('error', (err) => {
      log('Link', `UDP discovery socket error: ${err.message}`);
      clearTimeout(timer);
      finish();
    });
    sock.on('message', (buf, rinfo) => {
      try {
        const msg = JSON.parse(buf.toString('utf8'));
        if (!msg || msg.type !== 'vincent-phone') return;
        if (Number.isInteger(msg.port) && msg.port !== LINK_PORT) return;
        const host = rinfo && rinfo.address;
        if (!host) return;
        if (!found.has(host)) {
          found.set(host, {
            host,
            device: typeof msg.device === 'string' ? msg.device : '',
            bridgeVersion: typeof msg.bridgeVersion === 'string' ? msg.bridgeVersion : '',
          });
        }
        // One answer is enough to connect; stop listening right away.
        clearTimeout(timer);
        finish();
      } catch (_e) {}
    });
    sock.bind(0, () => {
      try {
        sock.setBroadcast(true);
      } catch (_e) {}
      const probe = Buffer.from(JSON.stringify({ type: DISCOVERY_MAGIC, v: 1 }));
      const { broadcasts } = localNetworkInfo();
      for (const target of broadcasts) {
        try {
          sock.send(probe, DISCOVERY_PORT, target, () => {});
        } catch (_e) {}
      }
      log('Link', `UDP discovery probe sent to ${broadcasts.join(', ')}:${DISCOVERY_PORT}`);
    });
  });
}

/**
 * Fallback when UDP broadcast is blocked (some routers isolate clients): probe
 * port 8787 across the local /24 subnets with a bounded worker pool.
 */
async function discoverByScan(timeoutMs = 2800) {
  const { subnets } = localNetworkInfo();
  const candidates = [];
  const seen = new Set();
  for (const s of subnets) {
    if (!isPrivateIpv4(s.self)) continue;
    const order = [1];
    for (let i = 2; i <= 254; i++) order.push(i);
    for (const i of order) {
      const host = `${s.base}.${i}`;
      if (host === s.self || seen.has(host)) continue;
      seen.add(host);
      candidates.push(host);
    }
    if (candidates.length >= 254 * 3) break;
  }
  if (!candidates.length) return [];
  const deadline = Date.now() + timeoutMs;
  const results = [];
  let next = 0;
  const worker = async () => {
    for (;;) {
      if (Date.now() >= deadline) return;
      const i = next++;
      if (i >= candidates.length) return;
      const remaining = Math.max(120, Math.min(600, deadline - Date.now()));
      const hello = await probeHello(candidates[i], remaining);
      if (hello) {
        results.push({
          host: candidates[i],
          device: typeof hello.device === 'string' ? hello.device : '',
          bridgeVersion: typeof hello.bridgeVersion === 'string' ? hello.bridgeVersion : '',
          hello,
        });
      }
    }
  };
  await Promise.all(Array.from({ length: 64 }, () => worker()));
  return results;
}

/** Find a phone on the same Wi-Fi network or phone hotspot and connect to it. */
async function setupWifiLink() {
  if (link.connected && link.hello && link.host) {
    return { ok: true, host: link.host, hello: link.hello };
  }
  log('Link', 'Searching for a phone on the local network');
  let candidates = await discoverByUdp(1800);
  if (!candidates.length) {
    log('Link', 'No UDP discovery reply; probing local subnets on port 8787');
    candidates = await discoverByScan(2800);
  }
  if (!candidates.length) {
    const error =
      'No phone found. Check that the phone and this PC are on the same Wi-Fi network — or turn on the phone\'s mobile hotspot and connect this PC to it — then open the Vincent app on the phone and press "Find my phone" again. You can also type the address shown in the phone app below.';
    log('Link', 'Discovery found no phone');
    return { ok: false, error };
  }
  let lastErr = '';
  for (const c of candidates.slice(0, 4)) {
    log('Link', `Phone candidate ${c.host}${c.device ? ` · ${c.device}` : ''}`);
    const res = await connectPhone(c.host, 5000);
    if (res.ok) {
      log('Link', `Phone found at ${c.host}${res.hello?.device ? ` (${res.hello.device})` : ''}`);
      return { ok: true, host: c.host, hello: res.hello };
    }
    lastErr = res.error || '';
  }
  return { ok: false, error: lastErr || 'A phone was found but it did not answer. Keep the Vincent app open and try again.' };
}

/* ------------------------------------------------------------------ */
/* Displays and the full-screen patch window                           */
/* ------------------------------------------------------------------ */

// Panel resolutions that Windows scales and Electron rounds off. At 225 %
// scaling a 3840 x 2400 panel has DIP bounds of 1707 x 1067, which converts to
// 3840.75 x 2400.75 px and rounds to 3841 x 2401. Snap to the real panel mode
// when it is within 2 px; otherwise round to the nearest even pixel.
const COMMON_RESOLUTIONS = [
  [3840, 2400], [3840, 2160], [3440, 1440], [2880, 1800], [3000, 2000], [2560, 1600], [2560, 1440],
  [2256, 1504], [1920, 1200], [1920, 1080], [1680, 1050], [1600, 900], [1440, 900], [1366, 768], [1280, 800],
  [1280, 720], [1024, 768],
];
function evenDimension(v) {
  const n = Math.round(v);
  if (n % 2 === 0) return n;
  return n - 1 > 0 ? n - 1 : n;
}
function cleanPhysicalSize(w, h) {
  for (const [cw, ch] of COMMON_RESOLUTIONS) {
    if (Math.abs(w - cw) <= 2 && Math.abs(h - ch) <= 2) return { width: cw, height: ch };
  }
  return { width: evenDimension(w), height: evenDimension(h) };
}

/** Physical pixel size of an Electron display (DIP bounds -> screen pixels), snapped to a round number. */
function physicalSize(d) {
  let w = 0;
  let h = 0;
  try {
    const r = screen.dipToScreenRect(null, d.bounds);
    if (r && r.width > 0 && r.height > 0) {
      w = r.width;
      h = r.height;
    }
  } catch (_e) {}
  if (!(w > 0 && h > 0)) {
    const s = d.scaleFactor > 0 ? d.scaleFactor : 1;
    w = d.bounds.width * s;
    h = d.bounds.height * s;
  }
  return cleanPhysicalSize(w, h);
}

function displayList() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => {
    const px = physicalSize(d);
    return {
      id: d.id,
      label: `Display ${i + 1}${d.id === primary ? ' · primary' : ''}${d.internal ? ' · built-in' : ''}`,
      name: `Display ${i + 1}`,
      width: px.width,
      height: px.height,
      dipWidth: d.bounds.width,
      dipHeight: d.bounds.height,
      x: d.bounds.x,
      y: d.bounds.y,
      scaleFactor: d.scaleFactor,
      rotation: d.rotation,
      refreshRate: Math.round(d.displayFrequency || 0),
      colorDepth: d.colorDepth || 0,
      primary: d.id === primary,
    };
  });
}

function clamp01(v) {
  return Math.min(1, Math.max(0, Number(v) || 0));
}

/* ------------------------------------------------------------------ */
/* Gamma ramp guard around the patch window                            */
/* ------------------------------------------------------------------ */

// While the patch window is open the display must show the tone curve the panel
// itself has, not a calibration curve loaded by Windows: a second session must
// not measure the first session's correction. The current ramp is saved, set to
// identity, read back, and restored when the window closes. If Windows refuses
// any step, the app log says so.
let rampGuard = { active: false, displayId: null, file: '', saved: false, identity: false };

// Crash safety: the saved ramp and its display ID are also written to a recovery
// file. A crash or force-kill leaves the identity ramp active; the next start
// restores the saved ramp from the recovery file.
// One recovery marker per display, so a pending restore for a disconnected
// display is not overwritten by a session on another display.
function rampMarkerFile(displayId) {
  const safe = String(displayId).replace(/[^A-Za-z0-9_-]/g, '_');
  return path.join(app.getPath('userData'), `ramp-guard-${safe}.json`);
}
function rampMarkerFiles() {
  try {
    return fs
      .readdirSync(app.getPath('userData'))
      .filter((f) => f === 'ramp-guard.json' || /^ramp-guard-.+\.json$/.test(f))
      .map((f) => path.join(app.getPath('userData'), f));
  } catch (_e) {
    return [];
  }
}
function writeRampMarker(g) {
  const marker = rampMarkerFile(g.displayId);
  try {
    fs.writeFileSync(marker, JSON.stringify({ displayId: g.displayId, file: g.file, savedAt: new Date().toISOString() }));
    return marker;
  } catch (e) {
    log('Ramp', `could not write the ramp recovery file: ${e.message}`);
    return '';
  }
}
function clearRampMarker(marker) {
  if (!marker) return;
  try {
    fs.unlinkSync(marker);
  } catch (_e) {}
}
function runColorHelperSync(args, timeout = 15000) {
  const { script } = colorHelperScript();
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const stdout = execFileSync(fs.existsSync(ps) ? ps : 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], {
    timeout,
    windowsHide: true,
    encoding: 'utf8',
  });
  const line = String(stdout || '').trim().split(/\r?\n/).filter((l) => l.trim().startsWith('{')).pop();
  if (!line) return { ok: false, error: 'The Windows color helper did not answer.' };
  try {
    return JSON.parse(line);
  } catch (e) {
    return { ok: false, error: `The Windows color helper output was not JSON: ${e.message}` };
  }
}

/** Restore ramps saved by previous runs that ended without a clean restore. */
function recoverRampFromCrash() {
  for (const marker of rampMarkerFiles()) {
    let m = null;
    try {
      m = JSON.parse(fs.readFileSync(marker, 'utf8'));
    } catch (_e) {}
    if (!m || !m.file || !fs.existsSync(m.file)) {
      log('Ramp', `removing stale ramp recovery file ${path.basename(marker)}: the saved ramp file is missing or unreadable`);
      clearRampMarker(marker);
      continue;
    }
    const center = displayCenter(m.displayId);
    if (!center) {
      log('Ramp', `display ${m.displayId}: saved gamma ramp from a previous run is still waiting to be restored; the display is not connected. The saved ramp is kept for the next start`);
      continue;
    }
    try {
      const res = runColorHelperSync(['-Action', 'ramp-restore', '-RampFile', m.file, '-Center', center]);
      if (res.ok) {
        log('Ramp', `display ${m.displayId}: gamma ramp restored from the crash recovery file (a previous run did not restore it)`);
        try {
          fs.unlinkSync(m.file);
        } catch (_e) {}
        clearRampMarker(marker);
      } else {
        log('Ramp', `display ${m.displayId}: crash recovery restore failed (${res.error || 'unknown'}); the saved ramp is kept for the next start`);
      }
    } catch (e) {
      log('Ramp', `gamma ramp crash recovery failed: ${e.message}; the saved ramp is kept for the next start`);
    }
  }
}

async function beginRampGuard(displayId) {
  if (rampGuard.active) await endRampGuard('restart');
  recoverRampFromCrash();
  const center = displayCenter(displayId);
  if (!center) {
    const res = {
      ok: false,
      saved: false,
      rampIdentity: false,
      error: `Display ${displayId} was not found, so the display gamma ramp could not be checked.`,
    };
    log('Ramp', res.error);
    return res;
  }
  // A unique file per session: a saved ramp kept because an earlier restore
  // failed is never overwritten by a new session.
  const file = path.join(
    colorHelperScript().dir,
    `session-ramp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`,
  );
  const args = ['-Action', 'ramp-clear', '-RampFile', file, '-Center', center];
  rampGuard = { active: true, displayId, file, saved: false, identity: false, marker: '' };
  const res = await runColorHelper(args, 30000);
  // The file has a unique name, so its presence proves the helper saved the
  // previous ramp even if the helper died before printing its JSON answer.
  let fileSaved = false;
  try {
    fileSaved = fs.existsSync(file) && fs.statSync(file).size === 768 * 2;
  } catch (_e) {}
  rampGuard.saved = fileSaved;
  rampGuard.identity = !!res.rampIdentity;
  if (rampGuard.saved) rampGuard.marker = writeRampMarker(rampGuard);
  if (res.ok && res.rampIdentity) {
    log('Ramp', `display ${displayId}: current gamma ramp saved; identity ramp confirmed by read-back for the session`);
  } else {
    log('Ramp', `display ${displayId}: identity ramp not confirmed${res.error ? ` (${res.error})` : ''}.`);
  }
  return res;
}

async function endRampGuard(why) {
  if (!rampGuard.active) return { ok: true };
  const g = rampGuard;
  rampGuard = { active: false, displayId: null, file: '', saved: false, identity: false, marker: '' };
  const marker = g.marker || rampMarkerFile(g.displayId);
  if (!g.saved) {
    log('Ramp', `no saved gamma ramp to restore (${why})`);
    try {
      fs.unlinkSync(g.file);
    } catch (_e) {}
    // This guard wrote no recovery marker; an older pending marker (if any)
    // belongs to an earlier saved ramp and is kept.
    return { ok: false, error: 'No saved gamma ramp.' };
  }
  const center = displayCenter(g.displayId);
  if (!center) {
    const res = {
      ok: false,
      error: `Display ${g.displayId} is not connected, so the saved gamma ramp cannot be restored to it. The saved ramp is kept in ${g.file} for the next start.`,
    };
    log('Ramp', `${res.error} (${why})`);
    return res;
  }
  const args = ['-Action', 'ramp-restore', '-RampFile', g.file, '-Center', center];
  const res = await runColorHelper(args, 30000);
  if (res.ok) {
    try {
      fs.unlinkSync(g.file);
    } catch (_e) {}
    clearRampMarker(marker);
  } else {
    log('Ramp', `saved ramp kept in ${g.file} for the next start (${why})`);
  }
  log('Ramp', `display ${g.displayId}: previous gamma ramp restore ${res.ok ? 'ok' : `failed (${res.error || 'unknown'})`} (${why})`);
  return res;
}

/** Blocking restore for app quit, so the saved ramp is not lost when Electron exits. */
function restoreRampOnQuit() {
  if (!rampGuard.active) return;
  const g = rampGuard;
  rampGuard = { active: false, displayId: null, file: '', saved: false, identity: false, marker: '' };
  const marker = g.marker || rampMarkerFile(g.displayId);
  if (!g.saved) return;
  try {
    const center = displayCenter(g.displayId);
    if (!center) {
      log('Ramp', `display ${g.displayId}: cannot restore the saved gamma ramp on quit because the display is not connected; the saved ramp is kept in ${g.file} for the next start`);
      return;
    }
    const res = runColorHelperSync(['-Action', 'ramp-restore', '-RampFile', g.file, '-Center', center]);
    if (res.ok) {
      log('Ramp', `display ${g.displayId}: previous gamma ramp restored on quit`);
      try {
        fs.unlinkSync(g.file);
      } catch (_e) {}
      clearRampMarker(marker);
    } else {
      log('Ramp', `gamma ramp restore on quit failed (${res.error || 'unknown'}); the saved ramp is kept for the next start`);
    }
  } catch (e) {
    log('Ramp', `gamma ramp restore on quit failed: ${e.message}; the saved ramp is kept for the next start`);
  }
}

async function openPatch(displayId, opts) {
  const all = screen.getAllDisplays();
  const explicit = displayId !== undefined && displayId !== null && displayId !== '';
  const d = explicit ? all.find((x) => String(x.id) === String(displayId)) : screen.getPrimaryDisplay();
  if (!d) {
    return {
      ok: false,
      error: `Display ${String(displayId)} was not found. Refresh the display list and pick the display again.`,
    };
  }
  await endRampGuard('reopen');
  if (patchWin && !patchWin.isDestroyed()) {
    const old = patchWin;
    patchWin = null;
    old.destroy();
  }
  stopPatchPowerBlocker();
  lastPatch = { r: 0, g: 0, b: 0 };
  // Verify mode: keep the Windows calibration curve loaded, so the session
  // measures the display through the installed profile. Normal calibration
  // resets and verifies the gamma ramp BEFORE any patch window exists, so a
  // failed guard never opens a window or starts a session.
  const keepRamp = !!(opts && opts.keepRamp);
  if (keepRamp) {
    log('Ramp', `display ${d.id}: calibration curve left active for a verification session`);
    rampGuard = { active: false, displayId: null, file: '', saved: false, identity: false, marker: '' };
  }
  const ramp = keepRamp ? { ok: true } : await beginRampGuard(d.id);
  const guardSaved = keepRamp ? false : rampGuard.saved;
  const guardIdentity = keepRamp ? true : rampGuard.identity;
  if (!keepRamp && (!ramp || !ramp.ok || !guardSaved || !guardIdentity)) {
    const detail = ramp && ramp.error ? ramp.error : 'the identity gamma ramp was not confirmed by read-back';
    const error =
      `The display tone curve could not be reset to identity and confirmed (${detail}). ` +
      'The session was not started, because the patches would be measured through the calibration curve Windows applies. ' +
      'Close other colour or gamma tools, restart the display or the app, and try again.';
    const restore = await endRampGuard('ramp guard failed');
    const restoreNote = !guardSaved
      ? ' No ramp was changed.'
      : restore && restore.ok
        ? ' Saved ramp restored and confirmed.'
        : ' Saved ramp could not be restored yet; it is kept for the next start.';
    log('Ramp', `openPatch refused on display ${d.id}: ${error}${restoreNote}`);
    return {
      ok: false,
      displayId: d.id,
      error,
      ramp: { saved: guardSaved, identity: guardIdentity, verified: false, error: detail },
    };
  }
  const b = d.bounds;
  let w;
  try {
    w = new BrowserWindow({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      frame: false,
      show: false,
      fullscreen: true,
      skipTaskbar: true,
      backgroundColor: '#000000',
      title: 'Vincent Display patch',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
  } catch (e) {
    const restore = await endRampGuard('patch window could not open');
    const restoreNote = restore && restore.ok ? ' Saved ramp restored and confirmed.' : ' Saved ramp could not be restored yet; it is kept for the next start.';
    const error = `The patch window could not open on display ${d.id}: ${e.message}.${restoreNote}`;
    log('Patch', error);
    return { ok: false, displayId: d.id, error, ramp: { saved: guardSaved, identity: guardIdentity, verified: true } };
  }
  patchWin = w;
  startPatchPowerBlocker();
  if (typeof w.setMenu === 'function') w.setMenu(null);
  w.once('ready-to-show', () => {
    if (!patchWin) return;
    w.setFullScreen(true);
    w.show();
    log('Patch', `full-screen window on display ${d.id} (${b.width}x${b.height} at ${b.x},${b.y})`);
  });
  w.on('closed', () => {
    // Only the current patch window owns the ramp guard. A window replaced by a
    // new openPatch call must not end the new session's guard when it closes.
    const current = patchWin === w;
    if (current) {
      patchWin = null;
      stopPatchPowerBlocker();
    }
    log('Patch', 'window closed');
    if (current) endRampGuard('patch window closed');
  });
  w.webContents.on('did-fail-load', (_e, code, desc) => log('Patch', `page failed to load: ${code} ${desc}`));
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (event) => event.preventDefault());
  w.loadFile(path.join(__dirname, '..', 'dist', 'patch.html'));
  return { ok: true, displayId: d.id, kept: keepRamp, ramp: { saved: guardSaved, identity: guardIdentity, verified: true, kept: keepRamp } };
}

function setPatch(color) {
  if (color && Number.isFinite(color.r) && Number.isFinite(color.g) && Number.isFinite(color.b)) {
    lastPatch = { r: clamp01(color.r), g: clamp01(color.g), b: clamp01(color.b) };
  }
  if (patchWin && !patchWin.isDestroyed()) patchWin.webContents.send('vincent:patch', lastPatch);
  return { ok: true };
}

async function closePatch() {
  const w = patchWin;
  // Detach first so the window's closed handler does not start a second,
  // un-awaited restore; closePatch itself waits for the ramp restore.
  patchWin = null;
  if (w && !w.isDestroyed()) w.close();
  // The closed handler ignores a detached window, so release the wake lock here.
  stopPatchPowerBlocker();
  await endRampGuard('patch window closed');
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* Main window                                                         */
/* ------------------------------------------------------------------ */

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#08090c',
    show: false,
    frame: false,
    title: 'Vincent Display',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.VINCENT_DEV_URL;
  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    win = null;
    closePatch();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
    if (!allowed) {
      event.preventDefault();
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
    }
  });
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

// The preload bridge is attached to both the app window and the full-screen
// patch window. Only the app window may drive privileged IPC (link discovery,
// Windows Color Management, display anchor); the patch window may only report
// that it is ready to receive patch colours.
function isMainSender(event) {
  return !!win && !win.isDestroyed() && !!event && event.sender === win.webContents;
}

const FORBIDDEN = (extra = {}) => ({ ok: false, error: 'Not allowed from this window.', steps: [], ...extra });

ipcMain.handle('vincent:window', (event, action) => {
  if (!isMainSender(event) || !win) return;
  if (action === 'minimize') win.minimize();
  else if (action === 'maximize') {
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  } else if (action === 'close') win.close();
});

ipcMain.handle('vincent:link-status', (event) =>
  isMainSender(event) ? linkStatus() : { connected: false, hello: null, port: LINK_PORT, host: null, logFile: '' },
);
ipcMain.handle('vincent:wifi-setup', (event) => (isMainSender(event) ? setupWifiLink() : FORBIDDEN()));
ipcMain.handle('vincent:link-connect', (event, host) => (isMainSender(event) ? connectPhone(host) : FORBIDDEN()));
ipcMain.handle('vincent:link-measure', (event, msg) =>
  isMainSender(event)
    ? measureRequest(msg)
    : { type: 'error', patchId: -1, code: 'FORBIDDEN', message: 'Not allowed from this window.' },
);
ipcMain.handle('vincent:link-end', (event) => (isMainSender(event) ? endRequest() : { ok: false }));
ipcMain.handle('vincent:link-disconnect', (event) => {
  if (!isMainSender(event)) return { connected: false, hello: null, port: LINK_PORT, host: null, logFile: '' };
  dropSocket('Disconnected by the user.');
  return linkStatus();
});
ipcMain.handle('vincent:displays', (event) => (isMainSender(event) ? displayList() : []));
ipcMain.handle('vincent:patch-open', (event, displayId, opts) => (isMainSender(event) ? openPatch(displayId, opts) : FORBIDDEN()));
ipcMain.handle('vincent:patch-set', (event, color) => (isMainSender(event) ? setPatch(color) : { ok: false }));
ipcMain.handle('vincent:patch-close', (event) => (isMainSender(event) ? closePatch() : { ok: false }));
ipcMain.handle('vincent:log-path', (event) => (isMainSender(event) ? logFile() : ''));
ipcMain.handle('vincent:show-log', (event) => {
  if (!isMainSender(event)) return;
  try {
    if (fs.existsSync(logFile())) shell.showItemInFolder(logFile());
    else shell.openPath(logDir());
  } catch (_e) {}
});
ipcMain.handle('vincent:open-external', (event, url) => {
  if (!isMainSender(event)) return;
  if (typeof url === 'string' && /^https?:\/\//.test(url)) shell.openExternal(url);
});
ipcMain.handle('vincent:display-anchor', (event) =>
  isMainSender(event) ? displayAnchorData() : { ok: false, error: 'Not allowed from this window.', edids: [], profiles: [] },
);
ipcMain.on('vincent:patch-ready', (event) => {
  if (!patchWin || patchWin.isDestroyed() || event.sender !== patchWin.webContents) return;
  patchWin.webContents.send('vincent:patch', lastPatch);
});

/* ------------------------------------------------------------------ */
/* Windows Color Management helper (electron/color-profile.ps1)        */
/* ------------------------------------------------------------------ */

function colorHelperScript() {
  // The script sits next to this file. In the packaged app it is inside
  // app.asar, where PowerShell cannot run it: copy it to a temp folder.
  const dir = path.join(os.tmpdir(), 'vincent-color');
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'color-profile.ps1');
  fs.writeFileSync(script, fs.readFileSync(path.join(__dirname, 'color-profile.ps1')));
  return { dir, script };
}

function runColorHelper(args, timeout = 120000) {
  return new Promise((resolve) => {
    let script;
    try {
      script = colorHelperScript();
    } catch (e) {
      resolve({ ok: false, error: `Could not prepare the Windows color helper: ${e.message}`, steps: [] });
      return;
    }
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const exe = fs.existsSync(ps) ? ps : 'powershell.exe';
    execFile(
      exe,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script.script, ...args],
      { timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const text = String(stdout || '').trim();
        const line = text.split(/\r?\n/).filter((l) => l.trim().startsWith('{')).pop();
        if (line) {
          try {
            const parsed = JSON.parse(line);
            log('Color', `helper ${args.slice(0, 2).join(' ')} -> ok=${parsed.ok}${parsed.error ? ` error=${parsed.error}` : ''}`);
            resolve(parsed);
            return;
          } catch (e) {
            log('Color', `helper output was not JSON: ${e.message}`);
          }
        }
        const msg = (stderr || text || (err && err.message) || 'no output').trim().slice(0, 600);
        log('Color', `helper failed: ${msg}`);
        resolve({ ok: false, error: `The Windows color helper did not answer: ${msg}`, steps: [] });
      },
    );
  });
}

/**
 * Display colour anchor discovery (EDID + factory ICC profiles).
 * Read-only PowerShell helper; the renderer parses and selects the anchor.
 * The helper script is copied out of app.asar like the colour helper.
 */
function displayAnchorScript() {
  const dir = path.join(os.tmpdir(), 'vincent-color');
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'display-anchor.ps1');
  fs.writeFileSync(script, fs.readFileSync(path.join(__dirname, 'display-anchor.ps1')));
  return script;
}

function asArray(v) {
  if (Array.isArray(v)) return v;
  return v === null || v === undefined ? [] : [v];
}

function displayAnchorData() {
  try {
    const script = displayAnchorScript();
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const exe = fs.existsSync(ps) ? ps : 'powershell.exe';
    const stdout = execFileSync(
      exe,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { timeout: 40000, windowsHide: true, encoding: 'utf8', maxBuffer: 24 * 1024 * 1024 },
    );
    const line = String(stdout || '').trim().split(/\r?\n/).filter((l) => l.trim().startsWith('{')).pop();
    if (!line) return { ok: false, error: 'The display anchor helper did not answer.', edids: [], profiles: [] };
    const parsed = JSON.parse(line);
    // PowerShell 5.1 collapses single-element arrays to one object.
    parsed.edids = asArray(parsed.edids);
    parsed.profiles = asArray(parsed.profiles);
    if (!Array.isArray(parsed.edids)) parsed.edids = [];
    if (!Array.isArray(parsed.profiles)) parsed.profiles = [];
    return parsed;
  } catch (e) {
    log('Anchor', `display anchor discovery failed: ${e.message}`);
    return { ok: false, error: e.message, edids: [], profiles: [] };
  }
}

/**
 * Physical pixel centre of an Electron display (DIP bounds → screen pixels).
 * An explicit display ID that is no longer connected returns '' — it never
 * falls back to the primary display, which would target the wrong monitor.
 */
function displayCenter(displayId) {
  try {
    const all = screen.getAllDisplays();
    const explicit = displayId !== undefined && displayId !== null && displayId !== '';
    const d = explicit ? all.find((x) => String(x.id) === String(displayId)) : screen.getPrimaryDisplay();
    if (!d) return '';
    const b = d.bounds;
    const p = screen.dipToScreenPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return '';
    return `${Math.round(p.x)},${Math.round(p.y)}`;
  } catch (_e) {
    return '';
  }
}

function missingDisplayResult(displayId) {
  return {
    ok: false,
    error: `The selected display (${String(displayId)}) is not connected any more. Refresh the display list and pick the display again.`,
    steps: [],
  };
}

function safeProfileName(name) {
  const base = path.basename(String(name || '')).replace(/[^A-Za-z0-9._-]/g, '_');
  return /\.ic[cm]$/i.test(base) ? base : `${base || 'vincent-profile'}.icc`;
}

async function colorStatus(displayId) {
  const explicit = displayId !== undefined && displayId !== null && displayId !== '';
  const center = displayCenter(displayId);
  if (explicit && !center) return missingDisplayResult(displayId);
  const args = ['-Action', 'status'];
  if (center) args.push('-Center', center);
  return runColorHelper(args, 30000);
}

async function colorSet(req) {
  const explicit = !!(req && req.displayId !== undefined && req.displayId !== null && req.displayId !== '');
  const center = displayCenter(req && req.displayId);
  if (explicit && !center) return missingDisplayResult(req.displayId);
  const { dir } = colorHelperScript();
  const iccFile = path.join(dir, 'profile.icc');
  const rampFile = path.join(dir, 'ramp.bin');
  try {
    if (!req || typeof req.iccBase64 !== 'string' || req.iccBase64.length < 100) {
      return { ok: false, error: 'No ICC profile data was passed to the helper.', steps: [] };
    }
    const icc = Buffer.from(req.iccBase64, 'base64');
    if (icc.length < 128 || icc.toString('latin1', 36, 40) !== 'acsp') {
      return { ok: false, error: 'The profile data is not a valid ICC profile.', steps: [] };
    }
    fs.writeFileSync(iccFile, icc);
    const args = ['-Action', 'set', '-IccSource', iccFile, '-ProfileName', safeProfileName(req.profileName)];
    if (center) args.push('-Center', center);
    if (typeof req.rampBase64 === 'string' && req.rampBase64.length > 0) {
      const ramp = Buffer.from(req.rampBase64, 'base64');
      if (ramp.length === 768 * 2) {
        fs.writeFileSync(rampFile, ramp);
        args.push('-RampFile', rampFile);
      }
    }
    return await runColorHelper(args, 180000);
  } catch (e) {
    log('Color', `set failed: ${e.message}`);
    return { ok: false, error: `The Windows color helper failed: ${e.message}`, steps: [] };
  } finally {
    for (const f of [iccFile, rampFile]) {
      try {
        fs.unlinkSync(f);
      } catch (_e) {}
    }
  }
}

async function colorRestore(req) {
  if (!req || !req.targetProfile) return { ok: false, error: 'No profile name was given to restore.', steps: [] };
  const explicit = req.displayId !== undefined && req.displayId !== null && req.displayId !== '';
  const center = displayCenter(req.displayId);
  if (explicit && !center) return missingDisplayResult(req.displayId);
  const args = ['-Action', 'restore', '-TargetProfile', safeProfileName(req.targetProfile)];
  if (center) args.push('-Center', center);
  return runColorHelper(args, 60000);
}

ipcMain.handle('vincent:color-status', (event, displayId) => (isMainSender(event) ? colorStatus(displayId) : FORBIDDEN()));
ipcMain.handle('vincent:color-set', (event, req) => (isMainSender(event) ? colorSet(req) : FORBIDDEN()));
ipcMain.handle('vincent:color-restore', (event, req) => (isMainSender(event) ? colorRestore(req) : FORBIDDEN()));

/* ------------------------------------------------------------------ */
/* Update check (read-only GitHub release lookup)                      */
/* ------------------------------------------------------------------ */

function checkForUpdate() {
  return new Promise((resolve) => {
    const current = app.getVersion();
    let done = false;
    let timer = null;
    let req = null;
    const finish = (r) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    };
    const fail = (error) => finish({ ok: false, current, error });
    try {
      req = electronNet.request({ method: 'GET', url: RELEASES_API, redirect: 'follow' });
    } catch (e) {
      fail(`Cannot ask GitHub for updates: ${e.message}`);
      return;
    }
    timer = setTimeout(() => {
      try {
        req.abort();
      } catch (_e) {}
      fail('GitHub did not answer within 10 s. Check the internet connection and try again.');
    }, 10000);
    req.setHeader('User-Agent', `Vincent-Display/${current}`);
    req.setHeader('Accept', 'application/vnd.github+json');
    req.on('response', (res) => {
      let body = '';
      res.on('data', (chunk) => {
        if (done) return;
        body += chunk.toString('utf8');
        if (body.length > 512 * 1024) {
          try {
            req.abort();
          } catch (_e) {}
          fail('GitHub sent an answer that is too large.');
        }
      });
      res.on('end', () => {
        if (done) return;
        if (res.statusCode === 404) {
          finish({ ok: true, current, latest: null, url: RELEASES_PAGE });
          return;
        }
        if (res.statusCode !== 200) {
          fail(`GitHub answered with status ${res.statusCode}.`);
          return;
        }
        try {
          const rel = JSON.parse(body);
          const latest = String(rel.tag_name || rel.name || '').replace(/^v/i, '').trim();
          if (!latest) {
            fail('The latest GitHub release has no version tag.');
            return;
          }
          const url = typeof rel.html_url === 'string' && /^https:\/\/github\.com\//.test(rel.html_url) ? rel.html_url : RELEASES_PAGE;
          finish({
            ok: true,
            current,
            latest,
            url,
            publishedAt: typeof rel.published_at === 'string' ? rel.published_at : null,
            notes: typeof rel.body === 'string' ? rel.body.slice(0, 2000) : '',
          });
        } catch (_e) {
          fail('GitHub sent an answer that could not be read.');
        }
      });
      res.on('error', (e) => fail(`Cannot reach GitHub (${e.message}).`));
    });
    req.on('error', (e) => fail(`Cannot reach GitHub (${e.message}).`));
    req.end();
  });
}

ipcMain.handle('vincent:check-update', (event) =>
  isMainSender(event) ? checkForUpdate() : { ok: false, current: app.getVersion(), error: 'Not allowed from this window.' },
);

/* ------------------------------------------------------------------ */
/* App lifecycle                                                       */
/* ------------------------------------------------------------------ */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    log('App', `Vincent Display ${app.getVersion()} start · Electron ${process.versions.electron} · log ${logFile()}`);
    recoverRampFromCrash();
    try {
      log('App', `displays: ${displayList().map((d) => `${d.label} ${d.width}x${d.height}@${d.refreshRate} ${d.colorDepth}-bit`).join(' | ')}`);
    } catch (_e) {}
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => {
    log('App', 'quit');
    restoreRampOnQuit();
    dropSocket('The PC app is closing.');
  });
}
