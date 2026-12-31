import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import type { Prefs } from './store';

/** True when the user has already dismissed a contextual tip. */
export function isTipDismissed(prefs: Prefs, id: string): boolean {
  return (prefs.dismissedTips ?? []).includes(id);
}

/** Remember that a contextual tip was dismissed so it stays hidden. */
export function dismissTip(prefs: Prefs, onPrefs: (p: Prefs) => void, id: string): void {
  const list = prefs.dismissedTips ?? [];
  if (list.includes(id)) return;
  onPrefs({ ...prefs, dismissedTips: [...list, id] });
}

/**
 * Small, plain-language guidance card used after the first-launch tour.
 * Can sit anywhere a short tip helps without adding another wall of text.
 */
export function TipCard({
  icon = 'sparkle',
  title,
  children,
  onDismiss,
  dismissLabel = 'Hide this tip',
  tone = 'default',
}: {
  icon?: IconName;
  title: string;
  children: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
  tone?: 'default' | 'gold';
}) {
  return (
    <div className={`tip-card ${tone === 'gold' ? 'gold' : ''}`}>
      <span className="tip-icon" aria-hidden="true">
        <Icon name={icon} width={14} height={14} />
      </span>
      <div className="tip-body">
        <div className="tip-title">{title}</div>
        <div className="tip-text">{children}</div>
      </div>
      {onDismiss && (
        <button type="button" className="tip-dismiss" onClick={onDismiss} aria-label={dismissLabel} title={dismissLabel}>
          <Icon name="x" width={12} height={12} />
        </button>
      )}
    </div>
  );
}

/** TipCard that hides itself after dismissal and remembers that in Prefs. */
export function DismissibleTip({
  id,
  prefs,
  onPrefs,
  icon,
  title,
  children,
}: {
  id: string;
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  icon?: IconName;
  title: string;
  children: ReactNode;
}) {
  if (isTipDismissed(prefs, id)) return null;
  return (
    <TipCard icon={icon} title={title} onDismiss={() => dismissTip(prefs, onPrefs, id)}>
      {children}
    </TipCard>
  );
}
