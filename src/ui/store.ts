import type { ColourReport } from '../core/camera-colour';
import type { CalibrationRecord } from '../core/profile';
import type { AnchorProfile, TrustLevel } from '../core/simulator';
import type { SessionResult } from '../core/session';

const KEY_REPORTS = 'vincent.reports.v1';
const KEY_COLOUR_REPORTS = 'vincent.colourReports.v1';
const KEY_CALIBRATIONS = 'vincent.calibrations.v1';
const KEY_ANCHORS = 'vincent.anchors.v1';
const KEY_PREFS = 'vincent.prefs.v1';

export interface ReportRecord {
  id: string;
  createdAt: string;
  result: SessionResult;
  reverted: boolean;
}

export interface ColourReportRecord {
  id: string;
  createdAt: string;
  report: ColourReport;
}

export interface Prefs {
  pace: 'standard' | 'fast';
  /** True once the first-launch tutorial has been completed or skipped. */
  onboarded: boolean;
  /** Contextual tip ids the user has dismissed so guidance stays out of the way. */
  dismissedTips: string[];
}

const DEFAULT_PREFS: Prefs = { pace: 'standard', onboarded: false, dismissedTips: [] };

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is full or unavailable: the app keeps working in memory.
  }
}

export function loadReports(): ReportRecord[] {
  const list = readJson<ReportRecord[]>(KEY_REPORTS, []);
  return Array.isArray(list) ? list : [];
}

export function saveReports(list: ReportRecord[]): void {
  writeJson(KEY_REPORTS, list);
}

/** Save a finished session. Keeps the newest 15 reports. */
export function persistReport(result: SessionResult): ReportRecord[] {
  const list = loadReports().filter((r) => r.id !== result.id);
  const rec: ReportRecord = { id: result.id, createdAt: result.createdAt, result, reverted: false };
  const next = [rec, ...list].slice(0, 15);
  saveReports(next);
  return next;
}

export function updateReport(id: string, patch: Partial<Pick<ReportRecord, 'reverted'>>): ReportRecord[] {
  const next = loadReports().map((r) => (r.id === id ? { ...r, ...patch } : r));
  saveReports(next);
  return next;
}

export function deleteReport(id: string): ReportRecord[] {
  const next = loadReports().filter((r) => r.id !== id);
  saveReports(next);
  return next;
}

export function clearReports(): ReportRecord[] {
  saveReports([]);
  return [];
}

export function loadColourReports(): ColourReportRecord[] {
  const list = readJson<ColourReportRecord[]>(KEY_COLOUR_REPORTS, []);
  if (!Array.isArray(list)) return [];
  return list.filter((r) => Boolean(r) && typeof r.id === 'string' && r.report?.schema === 'vincent.colour/1');
}

export function saveColourReports(list: ColourReportRecord[]): void {
  writeJson(KEY_COLOUR_REPORTS, list);
}

/** Save a finished colour estimate. Keeps the newest 15 estimates. */
export function persistColourReport(report: ColourReport): ColourReportRecord[] {
  const id = `colour-${report.createdAt.replace(/[^0-9]/g, '').slice(0, 17)}`;
  const list = loadColourReports().filter((r) => r.id !== id);
  const rec: ColourReportRecord = { id, createdAt: report.createdAt, report };
  const next = [rec, ...list].slice(0, 15);
  saveColourReports(next);
  return next;
}

export function deleteColourReport(id: string): ColourReportRecord[] {
  const next = loadColourReports().filter((r) => r.id !== id);
  saveColourReports(next);
  return next;
}

export function clearColourReports(): ColourReportRecord[] {
  saveColourReports([]);
  return [];
}

export function loadCalibrations(): CalibrationRecord[] {
  const list = readJson<CalibrationRecord[]>(KEY_CALIBRATIONS, []);
  if (!Array.isArray(list)) return [];
  return list.filter((r) => Boolean(r) && typeof r.id === 'string' && r.schema === 'vincent.calibration/1' && Boolean(r.tone?.diagnostic));
}

export function saveCalibrations(list: CalibrationRecord[]): void {
  writeJson(KEY_CALIBRATIONS, list);
}

/** Save a finished calibration. Keeps the newest 8 calibrations. */
export function persistCalibration(record: CalibrationRecord): CalibrationRecord[] {
  const list = loadCalibrations().filter((r) => r.id !== record.id);
  const next = [record, ...list].slice(0, 8);
  saveCalibrations(next);
  return next;
}

export function deleteCalibration(id: string): CalibrationRecord[] {
  const next = loadCalibrations().filter((r) => r.id !== id);
  saveCalibrations(next);
  return next;
}

/** Newest calibration for a display (matched by id, then by name), used as the verification baseline. */
export function latestCalibrationFor(calibrations: CalibrationRecord[], displayId: string | null, displayName: string): CalibrationRecord | null {
  if (displayId) {
    const hit = calibrations.find((c) => c.displayId === displayId);
    if (hit) return hit;
  }
  return calibrations.find((c) => c.displayName === displayName) ?? null;
}

export function loadAnchors(): AnchorProfile[] {
  const list = readJson<AnchorProfile[]>(KEY_ANCHORS, []);
  return Array.isArray(list) ? list : [];
}

export function saveAnchor(anchor: AnchorProfile): AnchorProfile[] {
  const list = loadAnchors().filter((a) => a.id !== anchor.id);
  const next = [anchor, ...list];
  writeJson(KEY_ANCHORS, next);
  return next;
}

export function clearAnchors(): AnchorProfile[] {
  writeJson(KEY_ANCHORS, []);
  return [];
}

export function findAnchor(
  anchors: AnchorProfile[],
  phoneId: string,
  displayId: string,
  level: TrustLevel,
): AnchorProfile | null {
  if (level === 'C') return null;
  return anchors.find((a) => a.phoneId === phoneId && a.displayId === displayId && a.level === level) ?? null;
}

export function loadPrefs(): Prefs {
  const raw = readJson<Partial<Prefs>>(KEY_PREFS, {});
  return {
    ...DEFAULT_PREFS,
    ...raw,
    dismissedTips: Array.isArray(raw.dismissedTips) ? raw.dismissedTips.filter((x): x is string => typeof x === 'string') : [],
  };
}

export function savePrefs(prefs: Prefs): void {
  writeJson(KEY_PREFS, prefs);
}
