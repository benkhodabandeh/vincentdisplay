import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import type { TrustLevel } from '../core/simulator';

export function Chip({
  tone = 'muted',
  children,
  pulse,
}: {
  tone?: 'muted' | 'gold' | 'ok' | 'bad' | 'warn' | 'info' | 'violet';
  children: ReactNode;
  pulse?: boolean;
}) {
  return (
    <span className={`chip ${tone === 'muted' ? '' : tone} ${pulse ? 'pulse' : ''}`}>
      {pulse && <span className="dot" />}
      {children}
    </span>
  );
}

export function TrustChip({ level, short, simulated = false }: { level: TrustLevel; short?: boolean; simulated?: boolean }) {
  if (level === 'A') return <Chip tone="gold">Level A{short ? '' : ' · Reference-anchored'}</Chip>;
  // Simulated Level B is a spectral model; live Level B is a camera estimate
  // anchored to the panel's factory ICC/EDID. Never label the live path as spectral.
  if (level === 'B') return <Chip tone="info">Level B{short ? '' : simulated ? ' · Spectrally modelled (simulated)' : ' · Camera + factory-profile estimate'}</Chip>;
  return <Chip tone="violet">Level C{short ? '' : ' · Unanchored · Diagnostic'}</Chip>;
}

export function Note({ tone, icon = 'info', children }: { tone?: 'ok' | 'warn' | 'bad'; icon?: IconName; children: ReactNode }) {
  return (
    <div className={`note ${tone ?? ''}`}>
      <Icon name={icon} />
      <div>{children}</div>
    </div>
  );
}

export function SectionTitle({ title, hint }: { title: string; hint?: ReactNode }) {
  return (
    <div className="section-title">
      <h2>{title}</h2>
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ animation: 'spin 1.1s linear infinite' }}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

export function DeviceGlyph() {
  return <div className="tile-glyph" />;
}

export function SelectDot({ on }: { on: boolean }) {
  return <span className="check-dot">{on && <Icon name="check" strokeWidth={2.6} />}</span>;
}

export function VerdictChip({ verdict }: { verdict: 'pass' | 'fail' | 'diagnostic' }) {
  if (verdict === 'pass') return <Chip tone="ok">All gates passed</Chip>;
  if (verdict === 'fail') return <Chip tone="bad">Gate failed</Chip>;
  return <Chip tone="violet">Diagnostic only</Chip>;
}
