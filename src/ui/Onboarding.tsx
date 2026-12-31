import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { PlacementArt } from './PlacementGuide';

interface Slide {
  eyebrow: string;
  title: ReactNode;
  body: string;
  tips: string[];
  visual: ReactNode;
  label: string;
}

function WelcomeArt() {
  return (
    <svg className="onboard-svg" viewBox="0 0 320 220" role="img" aria-label="A monitor showing a smooth tone curve and colour swatches, with a phone measuring the screen">
      <defs>
        <linearGradient id="ob-screen" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1b1e29" />
          <stop offset="100%" stopColor="#0d0f15" />
        </linearGradient>
        <linearGradient id="ob-curve" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#c79f5f" />
          <stop offset="100%" stopColor="#f6e0b4" />
        </linearGradient>
      </defs>
      <rect x="18" y="22" width="284" height="158" rx="14" fill="#0d0d13" stroke="#e6c48a" strokeOpacity="0.75" strokeWidth="2" />
      <rect x="30" y="34" width="260" height="134" rx="5" fill="url(#ob-screen)" />
      <g stroke="rgba(255,255,255,0.08)" strokeWidth="1">
        <line x1="48" y1="140" x2="160" y2="140" />
        <line x1="48" y1="140" x2="48" y2="56" />
      </g>
      <path d="M48 140 C 88 138, 104 108, 124 88 S 148 58, 160 56" fill="none" stroke="url(#ob-curve)" strokeWidth="3" strokeLinecap="round" />
      <g>
        <rect x="182" y="58" width="22" height="22" rx="4" fill="#f3f1ec" />
        <rect x="210" y="58" width="22" height="22" rx="4" fill="#b6b4ae" />
        <rect x="238" y="58" width="22" height="22" rx="4" fill="#6c6b68" />
        <rect x="182" y="86" width="22" height="22" rx="4" fill="#e07a6a" />
        <rect x="210" y="86" width="22" height="22" rx="4" fill="#74d2a2" />
        <rect x="238" y="86" width="22" height="22" rx="4" fill="#7fa8ee" />
      </g>
      <text x="48" y="156" fill="#b6b4ae" fontSize="9" fontFamily="system-ui, sans-serif" letterSpacing="0.08em">
        TONE + COLOUR
      </text>
      <rect x="140" y="180" width="40" height="16" fill="#1a1a22" stroke="#e6c48a" strokeOpacity="0.35" />
      <rect x="104" y="196" width="112" height="7" rx="3.5" fill="#1a1a22" stroke="#e6c48a" strokeOpacity="0.35" />
      <g>
        <rect x="244" y="118" width="48" height="78" rx="10" fill="#16161f" stroke="#f2efe8" strokeOpacity="0.85" strokeWidth="2" />
        <circle cx="268" cy="142" r="11" fill="#0a0a10" stroke="#efc36b" strokeWidth="2.2" />
        <circle cx="268" cy="142" r="6" fill="#1c2a4a" stroke="#efc36b" strokeOpacity="0.6" />
        <circle cx="265.5" cy="139.5" r="2" fill="#cfe0ff" fillOpacity="0.85" />
        <text x="268" y="182" textAnchor="middle" fill="#b6b4ae" fontSize="8" fontFamily="system-ui, sans-serif">
          measuring
        </text>
      </g>
    </svg>
  );
}

function ConnectArt() {
  return (
    <svg className="onboard-svg" viewBox="0 0 320 220" role="img" aria-label="A laptop and a phone connected to the same Wi-Fi network, with no cable between them">
      <rect x="26" y="44" width="150" height="104" rx="10" fill="#0d0d13" stroke="#e6c48a" strokeOpacity="0.75" strokeWidth="2" />
      <rect x="36" y="54" width="130" height="84" rx="4" fill="#141722" />
      <rect x="48" y="66" width="58" height="8" rx="4" fill="#e6c48a" fillOpacity="0.75" />
      <rect x="48" y="82" width="96" height="5" rx="2.5" fill="rgba(255,255,255,0.16)" />
      <rect x="48" y="93" width="76" height="5" rx="2.5" fill="rgba(255,255,255,0.12)" />
      <rect x="48" y="108" width="44" height="16" rx="6" fill="#e6c48a" fillOpacity="0.85" />
      <path d="M10 150 H192 L178 166 H24 Z" fill="#1a1a22" stroke="#e6c48a" strokeOpacity="0.35" />

      <rect x="236" y="72" width="60" height="108" rx="12" fill="#16161f" stroke="#f2efe8" strokeOpacity="0.85" strokeWidth="2" />
      <rect x="243" y="80" width="46" height="88" rx="7" fill="#22222e" />
      <rect x="252" y="96" width="28" height="5" rx="2.5" fill="rgba(255,255,255,0.4)" />
      <rect x="252" y="108" width="20" height="5" rx="2.5" fill="rgba(255,255,255,0.22)" />
      <circle cx="266" cy="146" r="7" fill="none" stroke="#e6c48a" strokeWidth="1.8" />
      <circle cx="266" cy="146" r="2" fill="#e6c48a" />

      <g className="onboard-wifi" stroke="#e6c48a" strokeWidth="2.4" strokeLinecap="round" fill="none">
        <path d="M184 118 a 34 34 0 0 1 48 0" />
        <path d="M193 128 a 22 22 0 0 1 30 0" />
        <path d="M201 138 a 10 10 0 0 1 14 0" />
        <circle cx="208" cy="146" r="3" fill="#e6c48a" stroke="none" />
      </g>
      <line x1="176" y1="118" x2="184" y2="112" stroke="rgba(230,196,138,0.6)" strokeWidth="1.5" strokeDasharray="3 4" />
      <line x1="240" y1="112" x2="232" y2="118" stroke="rgba(230,196,138,0.6)" strokeWidth="1.5" strokeDasharray="3 4" />

      <g>
        <rect x="86" y="178" width="148" height="24" rx="12" fill="#16161f" stroke="rgba(230,196,138,0.5)" />
        <text x="160" y="194" textAnchor="middle" fill="#f6e0b4" fontSize="10" fontWeight="600" fontFamily="system-ui, sans-serif">
          Same Wi-Fi · no cable
        </text>
      </g>
    </svg>
  );
}

function RunArt() {
  return (
    <svg className="onboard-svg" viewBox="0 0 320 220" role="img" aria-label="A monitor showing a measured grey patch with a progress bar underneath, while the phone reads it">
      <rect x="26" y="18" width="268" height="152" rx="14" fill="#0d0d13" stroke="#e6c48a" strokeOpacity="0.75" strokeWidth="2" />
      <rect x="38" y="30" width="244" height="128" rx="5" fill="#f4efe3" />
      <rect x="54" y="46" width="84" height="28" rx="6" fill="#1b1e29" />
      <text x="96" y="64" textAnchor="middle" fill="#e6c48a" fontSize="10" fontWeight="600" fontFamily="system-ui, sans-serif">
        PATCH 12 / 20
      </text>
      <g>
        <rect x="54" y="88" width="52" height="26" rx="5" fill="#d9d1c0" />
        <rect x="112" y="88" width="52" height="26" rx="5" fill="#a8a08f" />
        <rect x="170" y="88" width="52" height="26" rx="5" fill="#6e6759" />
        <rect x="228" y="88" width="40" height="26" rx="5" fill="#3c382f" />
      </g>
      <text x="38" y="140" fill="#14141c" fillOpacity="0.65" fontSize="9" fontFamily="system-ui, sans-serif" letterSpacing="0.08em">
        KEEP STILL · DON’T MOVE THE MOUSE
      </text>
      <rect x="140" y="170" width="40" height="14" fill="#1a1a22" stroke="#e6c48a" strokeOpacity="0.35" />
      <rect x="104" y="184" width="112" height="7" rx="3.5" fill="#1a1a22" stroke="#e6c48a" strokeOpacity="0.35" />

      <g>
        <rect x="54" y="192" width="212" height="10" rx="5" fill="rgba(255,255,255,0.09)" />
        <rect className="onboard-progress" x="54" y="192" width="128" height="10" rx="5" fill="#e6c48a" />
      </g>
      <g>
        <rect x="252" y="118" width="52" height="82" rx="11" fill="#16161f" stroke="#f2efe8" strokeOpacity="0.85" strokeWidth="2" />
        <circle cx="278" cy="146" r="12" fill="#0a0a10" stroke="#efc36b" strokeWidth="2.4" />
        <circle cx="278" cy="146" r="7" fill="#1c2a4a" stroke="#efc36b" strokeOpacity="0.6" />
        <circle cx="275" cy="143" r="2.2" fill="#cfe0ff" fillOpacity="0.85" />
      </g>
    </svg>
  );
}

function ResultArt() {
  return (
    <svg className="onboard-svg" viewBox="0 0 320 220" role="img" aria-label="A saved report card with a green tick, a passed result and a simple tone graph">
      <rect x="66" y="18" width="188" height="184" rx="14" fill="#0f1118" stroke="rgba(255,255,255,0.14)" />
      <rect x="86" y="38" width="76" height="9" rx="4.5" fill="#e6c48a" fillOpacity="0.8" />
      <rect x="86" y="54" width="112" height="5" rx="2.5" fill="rgba(255,255,255,0.16)" />
      <g>
        <circle cx="104" cy="96" r="18" fill="rgba(111,214,164,0.14)" stroke="#6fd6a4" strokeWidth="2" />
        <path d="m96 96 6 6 10-12" fill="none" stroke="#6fd6a4" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        <text x="132" y="93" fill="#f3f1ec" fontSize="13" fontWeight="600" fontFamily="system-ui, sans-serif">
          Passed
        </text>
        <text x="132" y="108" fill="#b6b4ae" fontSize="9" fontFamily="system-ui, sans-serif">
          Saved automatically
        </text>
      </g>
      <g>
        <line x1="88" y1="168" x2="232" y2="168" stroke="rgba(255,255,255,0.1)" />
        <line x1="88" y1="136" x2="232" y2="136" stroke="rgba(255,255,255,0.06)" />
        <path d="M88 164 C 116 160, 132 146, 150 136 S 200 126, 232 124" fill="none" stroke="#e6c48a" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="232" cy="124" r="4" fill="#f6e0b4" />
      </g>
      <g transform="translate(212 156)">
        <rect x="0" y="0" width="86" height="30" rx="15" fill="#16161f" stroke="rgba(230,196,138,0.6)" />
        <text x="43" y="19" textAnchor="middle" fill="#f6e0b4" fontSize="10" fontWeight="600" fontFamily="system-ui, sans-serif">
          Report saved
        </text>
      </g>
      <g fill="#e6c48a" fillOpacity="0.85">
        <path d="M42 64 l2.4 6.6 L51 73l-6.6 2.4L42 82l-2.4-6.6L33 73l6.6-2.4z" />
        <path d="M264 108 l1.8 4.8 4.8 1.8-4.8 1.8-1.8 4.8-1.8-4.8-4.8-1.8 4.8-1.8z" fillOpacity="0.55" />
      </g>
    </svg>
  );
}

const SLIDES: Slide[] = [
  {
    label: 'Welcome',
    eyebrow: 'Welcome',
    title: (
      <>
        Check your screen with <em>your phone.</em>
      </>
    ),
    body: 'Vincent Display uses your Android phone as a measuring camera to check how your monitor shows brightness and colour — and helps you make it better. No extra hardware, no cables and no phone settings to change.',
    tips: [
      'Works with Android phones that support RAW camera capture — the app checks for you',
      'Everything stays on this computer — nothing is uploaded',
      'First run takes about 10 minutes',
    ],
    visual: <WelcomeArt />,
  },
  {
    label: 'Connect over Wi-Fi',
    eyebrow: 'Connect',
    title: (
      <>
        Put your phone on the <em>same Wi-Fi.</em>
      </>
    ),
    body: 'Connect your phone and this computer to the same Wi-Fi network. No Wi-Fi around? Turn on your phone’s mobile hotspot and connect this computer to it instead.',
    tips: [
      'Open the Vincent app on the phone and allow the camera',
      'Press “Find my phone” in this app — no cable or phone settings needed',
      'If it cannot find the phone, type the address shown in the phone app',
    ],
    visual: <ConnectArt />,
  },
  {
    label: 'Place the phone',
    eyebrow: 'Place',
    title: (
      <>
        Point the camera at <em>the screen.</em>
      </>
    ),
    body: 'Turn the phone so its back camera faces the centre of your screen. Rest it 5–15 cm away — a stand or a small stack of books works well.',
    tips: ['Dim the room and avoid glare on the screen', 'Keep the phone still — don’t touch it during the run', 'Leave the Vincent app open on the phone'],
    visual: <PlacementArt />,
  },
  {
    label: 'Measure',
    eyebrow: 'Measure',
    title: (
      <>
        Press Start calibration and <em>wait a few minutes.</em>
      </>
    ),
    body: 'The screen shows a series of colours while the phone measures them. Stay still and don’t move the mouse until the run finishes.',
    tips: ['The screen will flash pale and dark patches — this is normal', 'The phone sends only small brightness readings to this computer', 'You can stop at any time with Cancel session'],
    visual: <RunArt />,
  },
  {
    label: 'Result',
    eyebrow: 'Result',
    title: (
      <>
        See your result and <em>improve your screen.</em>
      </>
    ),
    body: 'When the run ends you get a simple result for your chosen target: what was measured, what changed, and whether it passed. Your report is saved automatically.',
    tips: [
      'Press “Set in Windows Color Management” to switch on the correction',
      'Use Verify current profile later to check the result again',
      'Replay this guide any time from Settings',
    ],
    visual: <ResultArt />,
  },
];

/** First-launch tutorial. Shows a short, plain-language walkthrough of the whole flow. */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const [index, setIndex] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);
  const total = SLIDES.length;
  const last = index === total - 1;
  const slide = SLIDES[index];

  useEffect(() => {
    cardRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDone();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setIndex((i) => Math.min(total - 1, i + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDone, total]);

  return (
    <div
      className="onboard-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onDone();
      }}
    >
      <div
        className="onboard-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboard-title"
        tabIndex={-1}
        ref={cardRef}
      >
        <div className="onboard-top">
          <span className="onboard-brand">
            Vincent <em>Display</em>
          </span>
          <button type="button" className="onboard-skip" onClick={onDone}>
            Skip tour
          </button>
        </div>

        <div className="onboard-body onboard-slide" key={index}>
          <div className="onboard-visual">{slide.visual}</div>
          <div className="onboard-copy">
            <div className="eyebrow">{slide.eyebrow}</div>
            <h2 id="onboard-title" className="onboard-title">
              {slide.title}
            </h2>
            <p className="onboard-text">{slide.body}</p>
            <ul className="onboard-tips">
              {slide.tips.map((tip) => (
                <li key={tip}>
                  <Icon name="check" width={14} height={14} strokeWidth={2.4} />
                  <span>{tip}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="onboard-foot">
          <div className="onboard-dots" aria-label="Tutorial progress">
            {SLIDES.map((s, i) => (
              <button
                key={s.label}
                type="button"
                className={`onboard-dot ${i === index ? 'active' : ''}`}
                aria-label={`Go to step ${i + 1} of ${total}: ${s.label}`}
                aria-current={i === index ? 'step' : undefined}
                onClick={() => setIndex(i)}
              />
            ))}
          </div>
          <div className="onboard-actions">
            {index > 0 && (
              <button type="button" className="btn subtle" onClick={() => setIndex((i) => Math.max(0, i - 1))}>
                <Icon name="arrowLeft" /> Back
              </button>
            )}
            {last ? (
              <button type="button" className="btn primary" onClick={onDone}>
                <Icon name="check" /> Get started
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={() => setIndex((i) => Math.min(total - 1, i + 1))}>
                Next <Icon name="arrowRight" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
