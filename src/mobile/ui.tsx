import type { ReactNode } from 'react';
import { Icon, type IconName } from '../ui/icons';

export type PillTone = 'muted' | 'gold' | 'ok' | 'bad' | 'warn' | 'info' | 'violet';

export function Pill({ tone = 'muted', pulse, children }: { tone?: PillTone; pulse?: boolean; children: ReactNode }) {
  return (
    <span className={`m-pill ${tone === 'muted' ? '' : tone}`}>
      {pulse && <span className="dot" />}
      {children}
    </span>
  );
}

export function LensGlyph() {
  return (
    <span className="m-lens">
      <i />
    </span>
  );
}

/** Circular progress ring with a centred count. */
export function Ring({ value, total, tone }: { value: number; total: number; tone: 'gold' | 'ok' | 'bad' }) {
  const r = 22;
  const c = 2 * Math.PI * r;
  const frac = total > 0 ? Math.min(1, value / total) : 0;
  const color = tone === 'ok' ? 'var(--ok)' : tone === 'bad' ? 'var(--bad)' : 'var(--gold)';
  return (
    <div className="m-ring" aria-label={`${value} of ${total}`}>
      <svg viewBox="0 0 52 52" aria-hidden="true">
        <circle cx="26" cy="26" r={r} fill="none" stroke="rgba(255,255,255,0.09)" strokeWidth="3" />
        <circle
          cx="26"
          cy="26"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={`${c * frac} ${c}`}
          style={{ transition: 'stroke-dasharray 0.5s ease, stroke 0.3s ease' }}
        />
      </svg>
      <b>
        {value}
        <small>/{total}</small>
      </b>
    </div>
  );
}

export function Spinner({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className="m-spin" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2.6" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export function Note({ tone, icon = 'info', children }: { tone?: 'warn' | 'bad'; icon?: IconName; children: ReactNode }) {
  return (
    <div className={`m-note ${tone ?? ''}`}>
      <Icon name={icon} />
      <div>{children}</div>
    </div>
  );
}

export function Kv({ label, value, tone }: { label: string; value: ReactNode; tone?: 'good' | 'bad' }) {
  return (
    <div className="m-kv-row">
      <span>{label}</span>
      <b className={tone ?? ''}>{value}</b>
    </div>
  );
}
