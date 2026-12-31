import { useId } from 'react';
import { Chip } from './common';
import { Icon } from './icons';

/**
 * Visual guide that shows where to put the phone, with a confirmation button.
 * The PC requires the confirmation before the session setup can continue.
 */
export function PlacementGuide({
  confirmed,
  onConfirm,
  onReset,
  eyebrow = 'Step 3',
}: {
  confirmed: boolean;
  onConfirm: () => void;
  onReset: () => void;
  eyebrow?: string;
}) {
  return (
    <>
      <div className="panel-head">
        <div>
          <div className="overline">{eyebrow}</div>
          <h3>Place the phone</h3>
          <p>Point the phone’s back camera at the centre of the screen and keep it still. The animation below shows how.</p>
        </div>
        {confirmed && (
          <Chip tone="ok">
            <Icon name="check" width={12} height={12} strokeWidth={2.6} /> In place
          </Chip>
        )}
      </div>
      <div className="place-grid">
        <PlacementArt />
        <ol className="place-steps">
          <li>
            Turn the phone around so its <b>back camera</b> faces the screen. Line the camera up with the <b>centre of the display</b>.
          </li>
          <li>
            Hold or rest it <b>5–15 cm</b> from the screen (about a hand’s width). A stand, a stack of books or a steady prop makes it easier to keep still.
          </li>
          <li>Dim the room and turn off lamps or lights that reflect on the screen. Face the phone’s own screen away from the display.</li>
          <li>Leave the Vincent app open on the phone and don’t touch either device until the session finishes.</li>
        </ol>
      </div>
      <div className="place-confirm">
        {confirmed ? (
          <>
            <Chip tone="ok">
              <Icon name="check" width={12} height={12} strokeWidth={2.6} /> Phone is in place
            </Chip>
            <button type="button" className="btn ghost sm" onClick={onReset}>
              Change
            </button>
          </>
        ) : (
          <button type="button" className="btn primary" onClick={onConfirm}>
            <Icon name="check" /> The phone is in place
          </button>
        )}
      </div>
    </>
  );
}

/**
 * Animated guide: the phone slides in front of the display, its back camera
 * lines up with the centre, and sight lines show what it is looking at.
 * The animation loops gently; it is turned off by prefers-reduced-motion.
 */
export function PlacementArt() {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const patchId = `vd-patch-${uid}`;
  const glowId = `vd-glow-${uid}`;
  return (
    <svg
      className="place-art"
      viewBox="0 0 320 220"
      role="img"
      aria-label="Animation: the phone moves in front of the centre of the display with its back camera facing the screen, about 5 to 15 centimetres away"
    >
      <defs>
        <radialGradient id={patchId} cx="50%" cy="50%" r="75%">
          <stop offset="0%" stopColor="#fffaf0" />
          <stop offset="100%" stopColor="#e9e1d2" />
        </radialGradient>
        <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#efc36b" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#efc36b" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* monitor */}
      <rect x="18" y="18" width="284" height="162" rx="12" fill="#0d0d13" stroke="#e6c48a" strokeOpacity="0.75" strokeWidth="2" />
      <rect x="30" y="30" width="260" height="138" rx="4" fill={`url(#${patchId})`} />
      <rect x="140" y="180" width="40" height="16" fill="#1a1a22" stroke="#e6c48a" strokeOpacity="0.35" />
      <rect x="104" y="196" width="112" height="7" rx="3.5" fill="#1a1a22" stroke="#e6c48a" strokeOpacity="0.35" />

      {/* target at the centre of the screen, with a pulsing ring */}
      <g stroke="#14141c" strokeOpacity="0.7" strokeWidth="1.6" fill="none">
        <circle cx="160" cy="100" r="26" />
        <circle cx="160" cy="100" r="3" fill="#14141c" />
        <line x1="160" y1="66" x2="160" y2="78" />
        <line x1="160" y1="122" x2="160" y2="134" />
        <line x1="126" y1="100" x2="138" y2="100" />
        <line x1="182" y1="100" x2="194" y2="100" />
      </g>
      <circle className="place-target-pulse" cx="160" cy="100" r="26" fill="none" stroke="#14141c" strokeWidth="1.6" />

      {/* sight lines from the lens to the patch */}
      <g className="place-sight" stroke="#14141c" strokeOpacity="0.35" strokeDasharray="5 5" strokeWidth="1.4">
        <line x1="160" y1="100" x2="44" y2="44" />
        <line x1="160" y1="100" x2="276" y2="44" />
        <line x1="160" y1="100" x2="44" y2="154" />
        <line x1="160" y1="100" x2="276" y2="154" />
      </g>

      {/* phone seen from the back, sliding in front of the centre */}
      <g className="place-phone">
        <ellipse className="place-glow" cx="160" cy="128" rx="62" ry="14" fill={`url(#${glowId})`} />
        <rect x="132" y="74" width="56" height="108" rx="12" fill="#16161f" stroke="#f2efe8" strokeOpacity="0.85" strokeWidth="2" />
        <rect x="137" y="79" width="46" height="98" rx="8" fill="#22222e" stroke="#f2efe8" strokeOpacity="0.18" />
        {/* back camera lens at the top of the phone, on the screen centre */}
        <circle className="place-lens-halo" cx="160" cy="100" r="18" fill="none" stroke="#efc36b" strokeWidth="1.4" />
        <circle className="place-lens" cx="160" cy="100" r="13" fill="#0a0a10" stroke="#efc36b" strokeWidth="2.4" />
        <circle cx="160" cy="100" r="8" fill="#1c2a4a" stroke="#efc36b" strokeOpacity="0.6" />
        <circle cx="157" cy="97" r="2.4" fill="#cfe0ff" fillOpacity="0.85" />
        <rect x="148" y="126" width="24" height="4" rx="2" fill="#3a3a4a" />
        <text x="194" y="142" fill="#14141c" fontWeight="700" fontSize="9.5" fontFamily="system-ui, sans-serif">
          back camera
        </text>
        <line x1="192" y1="139" x2="168" y2="107" stroke="#14141c" strokeOpacity="0.8" strokeWidth="1" />
      </g>

      {/* distance cue, shown once the phone is in place */}
      <g className="place-distance">
        <rect x="216" y="150" width="76" height="20" rx="10" fill="#16161f" fillOpacity="0.88" stroke="#e6c48a" strokeOpacity="0.65" />
        <text x="254" y="163.5" textAnchor="middle" fill="#f6e0b4" fontSize="9" fontWeight="600" fontFamily="system-ui, sans-serif">
          5–15 cm
        </text>
      </g>

      {/* labels */}
      <text x="36" y="44" fill="#14141c" fillOpacity="0.72" fontSize="8.5" fontFamily="system-ui, sans-serif" letterSpacing="0.06em">
        FULL-SCREEN PATCH
      </text>
      <text x="160" y="216" fill="#cfc8ba" fillOpacity="0.8" fontSize="8.5" textAnchor="middle" fontFamily="system-ui, sans-serif" letterSpacing="0.06em">
        CENTRE OF THE DISPLAY
      </text>
    </svg>
  );
}
