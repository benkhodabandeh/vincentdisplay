import { BRAND } from './brand';

/** Update check: compares the installed version with the latest GitHub release. */
export const REPOSITORY_URL = BRAND.repoUrl;
export const RELEASES_URL = BRAND.releasesUrl;

export interface UpdateInfo {
  ok: boolean;
  /** Installed app version. */
  current: string;
  /** Version of the latest published GitHub release, or null when none exists. */
  latest?: string | null;
  /** Release page to open in the browser. */
  url?: string;
  publishedAt?: string | null;
  notes?: string;
  error?: string;
}

/** Compare two dotted version strings ("1.2.3"). Returns > 0 when a is newer than b. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    String(v)
      .trim()
      .replace(/^v/i, '')
      .split(/[.+-]/)
      .map((p) => parseInt(p, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
