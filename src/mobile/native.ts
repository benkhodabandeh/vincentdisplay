/**
 * Bridge to the Android native layer (`window.VincentNative`, see VincentBridge.kt).
 * Events arrive on `window.__vincentNativeEvent(json)`.
 */
import type { UpdateInfo } from '../core/update';

export interface LinkInfo {
  listening: boolean;
  port: number;
  connected: boolean;
  /** Phone IPv4 addresses on Wi-Fi / hotspot, most likely first. */
  addresses?: string[];
  /** First usable phone address, shown on the PC when needed. */
  host?: string;
}

export interface NativeInfo {
  isNative: boolean;
  manufacturer: string;
  model: string;
  sdk: number;
  bridgeVersion: string;
  hasPermission: boolean;
  logPath: string;
}

export interface LiveCaps {
  phoneName?: string;
  manufacturer?: string;
  model?: string;
  osBuild?: string;
  sdk?: number;
  cameraList?: number;
  cameraId?: string | null;
  rawSupported?: boolean;
  manualSensor?: boolean;
  hardwareLevel?: string;
  rawBitDepth?: number;
  cfa?: string;
  rawSizes?: string[];
  whiteLevel?: number;
  isoRange?: [number, number];
  exposureRangeMs?: [number, number];
  lens?: string;
  ois?: boolean;
  flashPresent?: boolean;
  activeArray?: string;
}

export interface LiveReading {
  type: 'reading';
  patchId: number;
  frames: number;
  exposureMs: number;
  mean: [number, number, number];
  stdErrorPct: number;
  noisePct?: number;
  whiteClipPct: number;
  flags: string[];
  temperatureC: number;
}

export interface NativeErrorEvent {
  type: 'error';
  patchId?: number;
  code: string;
  message: string;
}

export type NativeEvent =
  | { type: 'open'; ok?: boolean; cameraId?: string }
  | { type: 'closed' }
  | LiveReading
  | NativeErrorEvent
  | { type: 'job'; patchId: number; label: string; index: number; total: number; exposureMs: number; frames: number }
  | { type: 'end'; ok: boolean; readings: number; durationMs: number }
  | { type: 'link'; listening: boolean; port: number; connected: boolean; addresses?: string[]; host?: string }
  | { type: 'permission'; camera: boolean; requestCode: number }
  | { type: 'preview'; image: string; width: number; height: number }
  | { type: 'preview-state'; on: boolean; width?: number; height?: number }
  | { type: 'preview-error'; code: string; message: string }
  | ({ type: 'update' } & UpdateInfo);

interface NativeBridge {
  info(): string;
  capabilities(): string;
  open(): void;
  close(): void;
  previewStart(): void;
  previewStop(): void;
  measure(patchId: number, exposureMs: number, frames: number, windowFraction: number): void;
  linkStart(): void;
  linkStop(): void;
  linkStatus(): string;
  requestPermission(): void;
  checkUpdate(): void;
  log(text: string): void;
  logPath(): string;
  logTail(maxLines: number): string;
}

const bridge = (): NativeBridge | null =>
  (window as unknown as { VincentNative?: NativeBridge }).VincentNative ?? null;

/** True when the page runs inside the Android app (not a browser preview). */
export const isNative = (): boolean => bridge() !== null;

/* ---------------------------- events ---------------------------- */

let hooked = false;
const listeners = new Set<(e: NativeEvent) => void>();

function ensureHook(): void {
  if (hooked) return;
  hooked = true;
  (window as unknown as { __vincentNativeEvent?: (json: string) => void }).__vincentNativeEvent = (json: string) => {
    try {
      const e = JSON.parse(json) as NativeEvent;
      for (const l of [...listeners]) l(e);
    } catch {
      // A malformed event is ignored. Native side logs everything.
    }
  };
}

export function subscribeNative(cb: (e: NativeEvent) => void): () => void {
  ensureHook();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Wait for the first native event that matches. Resolves null on timeout. */
export function waitNative(pred: (e: NativeEvent) => boolean, timeoutMs: number): Promise<NativeEvent | null> {
  return new Promise<NativeEvent | null>((resolve) => {
    let done = false;
    let timer = 0;
    const off = subscribeNative((e) => {
      if (done || !pred(e)) return;
      done = true;
      window.clearTimeout(timer);
      off();
      resolve(e);
    });
    timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      off();
      resolve(null);
    }, timeoutMs);
  });
}

/* ---------------------------- bridge API ---------------------------- */

function parse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const native = {
  info(): NativeInfo | null {
    const b = bridge();
    if (!b) return null;
    return parse<NativeInfo | null>(b.info(), null);
  },
  capabilities(): LiveCaps {
    const b = bridge();
    if (!b) return {};
    return parse<LiveCaps>(b.capabilities(), {});
  },
  open(): void {
    bridge()?.open();
  },
  close(): void {
    bridge()?.close();
  },
  previewStart(): void {
    bridge()?.previewStart();
  },
  previewStop(): void {
    bridge()?.previewStop();
  },
  measure(patchId: number, exposureMs: number, frames: number, windowFraction = 0.15): void {
    bridge()?.measure(patchId, exposureMs, frames, windowFraction);
  },
  linkStart(): void {
    bridge()?.linkStart();
  },
  linkStop(): void {
    bridge()?.linkStop();
  },
  linkStatus(): LinkInfo {
    const b = bridge();
    if (!b) return { listening: false, port: 8787, connected: false, addresses: [], host: '' };
    return parse<LinkInfo>(b.linkStatus(), { listening: false, port: 8787, connected: false, addresses: [], host: '' });
  },
  requestPermission(): void {
    bridge()?.requestPermission();
  },
  /** Ask the native layer to read the latest GitHub release. Answers with an `update` event. */
  checkUpdate(): void {
    bridge()?.checkUpdate();
  },
  log(text: string): void {
    try {
      bridge()?.log(text);
    } catch {
      // Logging must never break the UI.
    }
  },
  logPath(): string {
    try {
      return bridge()?.logPath() ?? '';
    } catch {
      return '';
    }
  },
  logTail(maxLines = 80): string {
    try {
      return bridge()?.logTail(maxLines) ?? '';
    } catch {
      return '';
    }
  },
};
