import type { XY } from '../core/color';

/* ------------------------------------------------------------------ */
/* CIE 1931 xy diagram                                                  */
/* ------------------------------------------------------------------ */

/** CIE 1931 2° standard observer (CMFs at 5 nm, 380–700 nm): λ, x̄, ȳ, z̄. */
const CMF: Array<[number, number, number, number]> = [
  [380, 0.001368, 0.000039, 0.00645], [385, 0.002236, 0.000064, 0.01055], [390, 0.004243, 0.00012, 0.02005],
  [395, 0.00765, 0.000217, 0.03621], [400, 0.01431, 0.000396, 0.06785], [405, 0.02319, 0.00064, 0.1102],
  [410, 0.04351, 0.00121, 0.2074], [415, 0.07763, 0.00218, 0.3713], [420, 0.13438, 0.004, 0.6456],
  [425, 0.21477, 0.0073, 1.03905], [430, 0.2839, 0.0116, 1.3856], [435, 0.3285, 0.01684, 1.62296],
  [440, 0.34828, 0.023, 1.74706], [445, 0.34806, 0.0298, 1.7826], [450, 0.3362, 0.038, 1.77211],
  [455, 0.3187, 0.048, 1.7441], [460, 0.2908, 0.06, 1.6692], [465, 0.2511, 0.0739, 1.5281],
  [470, 0.19536, 0.09098, 1.28764], [475, 0.1421, 0.1126, 1.0419], [480, 0.09564, 0.13902, 0.81295],
  [485, 0.05795, 0.1693, 0.6162], [490, 0.03201, 0.20802, 0.46518], [495, 0.0147, 0.2586, 0.3533],
  [500, 0.0049, 0.323, 0.272], [505, 0.0024, 0.4073, 0.2123], [510, 0.0093, 0.503, 0.1582],
  [515, 0.0291, 0.6082, 0.1117], [520, 0.06327, 0.71, 0.07825], [525, 0.1096, 0.7932, 0.05725],
  [530, 0.1655, 0.862, 0.04216], [535, 0.22575, 0.91485, 0.02984], [540, 0.2904, 0.954, 0.0203],
  [545, 0.3597, 0.9803, 0.0134], [550, 0.43345, 0.99495, 0.00875], [555, 0.51205, 1.0, 0.00575],
  [560, 0.5945, 0.995, 0.0039], [565, 0.6784, 0.9786, 0.00275], [570, 0.7621, 0.952, 0.0021],
  [575, 0.8425, 0.9154, 0.0018], [580, 0.9163, 0.87, 0.00165], [585, 0.9786, 0.8163, 0.0014],
  [590, 1.0263, 0.757, 0.0011], [595, 1.0567, 0.6949, 0.001], [600, 1.0622, 0.631, 0.0008],
  [605, 1.0456, 0.5668, 0.0006], [610, 1.0026, 0.503, 0.00034], [615, 0.9384, 0.4412, 0.00024],
  [620, 0.85445, 0.381, 0.00019], [625, 0.7514, 0.321, 0.0001], [630, 0.6424, 0.265, 0.00005],
  [635, 0.5419, 0.217, 0.00003], [640, 0.4479, 0.175, 0.00002], [645, 0.3608, 0.1382, 0.00001],
  [650, 0.2835, 0.107, 0.0], [655, 0.2187, 0.0816, 0.0], [660, 0.1649, 0.061, 0.0],
  [665, 0.1212, 0.04458, 0.0], [670, 0.0874, 0.032, 0.0], [675, 0.0636, 0.0232, 0.0],
  [680, 0.04677, 0.017, 0.0], [685, 0.0329, 0.01192, 0.0], [690, 0.0227, 0.00821, 0.0],
  [695, 0.01584, 0.005723, 0.0], [700, 0.011359, 0.004102, 0.0],
];

function cmfToXy(x: number, y: number, z: number): XY {
  const s = x + y + z;
  return { x: x / s, y: y / s };
}

function locusXy(lambda: number): XY {
  const lo = CMF[0];
  const hi = CMF[CMF.length - 1];
  if (lambda <= lo[0]) return cmfToXy(lo[1], lo[2], lo[3]);
  if (lambda >= hi[0]) return cmfToXy(hi[1], hi[2], hi[3]);
  const i = Math.min(CMF.length - 2, Math.floor((lambda - lo[0]) / 5));
  const a = CMF[i];
  const b = CMF[i + 1];
  const t = (lambda - a[0]) / (b[0] - a[0]);
  return cmfToXy(a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2]), a[3] + t * (b[3] - a[3]));
}

const LOCUS: XY[] = CMF.map(([, x, y, z]) => cmfToXy(x, y, z));

const WAVE_LABELS = [460, 480, 500, 520, 540, 560, 580, 600, 620];

const S = 520;
const LX = 32;
const TY = 12;
const MAX_Y = 0.86;
const GW = LX + 0.76 * S + 10;
const GH = TY + MAX_Y * S + 26;

const px = (x: number) => LX + x * S;
const py = (y: number) => TY + (MAX_Y - y) * S;

export interface GamutPoint {
  x: number;
  y: number;
  color: string;
  title?: string;
}

export function GamutChart({
  target,
  native,
  points,
  whiteTarget,
  whiteMeasured,
  targetLabel,
}: {
  target: XY[];
  native: XY[] | null;
  points: GamutPoint[];
  whiteTarget: XY;
  whiteMeasured: XY | null;
  targetLabel: string;
}) {
  const locusPath = LOCUS.map((p, i) => `${i === 0 ? 'M' : 'L'}${px(p.x).toFixed(1)} ${py(p.y).toFixed(1)}`).join(' ') + ' Z';
  const tri = (pts: XY[]) => pts.map((p) => `${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${GW} ${GH}`} className="chart-svg" role="img" aria-label="CIE 1931 xy chromaticity diagram">
      <defs>
        <clipPath id="locus-clip">
          <path d={locusPath} />
        </clipPath>
        <radialGradient id="diagram-bg" cx="50%" cy="50%" r="60%">
          <stop offset="0%" stopColor="rgba(255,255,255,0.05)" />
          <stop offset="100%" stopColor="rgba(255,255,255,0.01)" />
        </radialGradient>
      </defs>
      {/* grid */}
      {[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7].map((v) => (
        <g key={v}>
          <line x1={px(v)} y1={py(0)} x2={px(v)} y2={py(MAX_Y)} stroke="rgba(255,255,255,0.04)" strokeWidth="1" />
          <text x={px(v)} y={py(0) + 16} fill="rgba(255,255,255,0.3)" fontSize="9" textAnchor="middle" fontFamily="JetBrains Mono Variable, monospace">
            {v.toFixed(1)}
          </text>
        </g>
      ))}
      {[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].map((v) => (
        <g key={v}>
          <line x1={px(0)} y1={py(v)} x2={px(0.76)} y2={py(v)} stroke="rgba(255,255,255,0.04)" strokeWidth="1" />
          <text x={px(0) - 6} y={py(v) + 3} fill="rgba(255,255,255,0.3)" fontSize="9" textAnchor="end" fontFamily="JetBrains Mono Variable, monospace">
            {v.toFixed(1)}
          </text>
        </g>
      ))}
      <path d={locusPath} fill="url(#diagram-bg)" stroke="rgba(255,255,255,0.28)" strokeWidth="1.2" />
      {/* subtle spectral tint inside the locus */}
      <g clipPath="url(#locus-clip)" opacity="0.5">
        <path d={locusPath} fill="none" stroke="rgba(230,196,138,0.1)" strokeWidth="30" />
      </g>
      {/* wavelength labels */}
      {WAVE_LABELS.map((l) => {
        const p = locusXy(l);
        const dx = p.x - 0.33;
        const dy = p.y - 0.33;
        const len = Math.hypot(dx, dy) || 1;
        const lx = px(p.x) + (dx / len) * 14;
        const ly = py(p.y) - (dy / len) * 12;
        return (
          <text key={l} x={lx} y={ly} fill="rgba(255,255,255,0.32)" fontSize="8.5" textAnchor="middle" fontFamily="JetBrains Mono Variable, monospace">
            {l}
          </text>
        );
      })}
      {/* target gamut */}
      <polygon points={tri(target)} fill="rgba(230,196,138,0.07)" stroke="rgba(230,196,138,0.85)" strokeWidth="1.4" strokeLinejoin="round" />
      {target.map((p, i) => (
        <text
          key={i}
          x={px(p.x) + (i === 0 ? 6 : i === 1 ? -4 : -8)}
          y={py(p.y) + (i === 0 ? -7 : i === 1 ? -8 : 14)}
          fill="rgba(230,196,138,0.8)"
          fontSize="9"
          textAnchor={i === 1 ? 'middle' : i === 0 ? 'start' : 'end'}
          fontFamily="JetBrains Mono Variable, monospace"
        >
          {targetLabel}
        </text>
      ))}
      {/* native gamut */}
      {native && (
        <polygon points={tri(native)} fill="none" stroke="rgba(255,255,255,0.45)" strokeWidth="1.2" strokeDasharray="4 4" strokeLinejoin="round" />
      )}
      {/* measured points */}
      {points.map((p, i) => (
        <circle key={i} cx={px(p.x)} cy={py(p.y)} r="3.4" fill={p.color} stroke="rgba(0,0,0,0.55)" strokeWidth="0.9">
          <title>{p.title}</title>
        </circle>
      ))}
      {/* white points */}
      <g stroke="rgba(230,196,138,0.95)" strokeWidth="1.4">
        <line x1={px(whiteTarget.x) - 5} y1={py(whiteTarget.y) - 5} x2={px(whiteTarget.x) + 5} y2={py(whiteTarget.y) + 5} />
        <line x1={px(whiteTarget.x) - 5} y1={py(whiteTarget.y) + 5} x2={px(whiteTarget.x) + 5} y2={py(whiteTarget.y) - 5} />
      </g>
      {whiteMeasured && (
        <circle cx={px(whiteMeasured.x)} cy={py(whiteMeasured.y)} r="5" fill="none" stroke="rgba(255,255,255,0.9)" strokeWidth="1.4">
          <title>Measured white</title>
        </circle>
      )}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Generic line chart (tone curves)                                     */
/* ------------------------------------------------------------------ */

export interface LineSeries {
  name: string;
  color: string;
  dash?: string;
  width?: number;
  points: Array<[number, number]>;
  dots?: boolean;
}

export function LineChart({
  series,
  xLabel,
  yLabel,
}: {
  series: LineSeries[];
  xLabel: string;
  yLabel: string;
}) {
  const W = 560;
  const H = 270;
  const L = 46;
  const R = 14;
  const T = 14;
  const B = 36;
  const pw = W - L - R;
  const ph = H - T - B;
  const X = (v: number) => L + v * pw;
  const Y = (v: number) => T + (1 - Math.max(0, Math.min(1, v))) * ph;
  const path = (pts: Array<[number, number]>) => pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label="Tone curve">
      {[0, 0.2, 0.4, 0.6, 0.8, 1].map((v) => (
        <g key={v}>
          <line x1={L} y1={Y(v)} x2={W - R} y2={Y(v)} stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
          <text x={L - 8} y={Y(v) + 3} fill="rgba(255,255,255,0.35)" fontSize="9.5" textAnchor="end" fontFamily="JetBrains Mono Variable, monospace">
            {v.toFixed(1)}
          </text>
        </g>
      ))}
      {[0, 0.25, 0.5, 0.75, 1].map((v) => (
        <g key={v}>
          <line x1={X(v)} y1={T} x2={X(v)} y2={H - B} stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
          <text x={X(v)} y={H - B + 17} fill="rgba(255,255,255,0.35)" fontSize="9.5" textAnchor="middle" fontFamily="JetBrains Mono Variable, monospace">
            {v === 0 ? '0' : v === 1 ? '1' : v.toFixed(2)}
          </text>
        </g>
      ))}
      <text x={L + pw / 2} y={H - 4} fill="rgba(255,255,255,0.35)" fontSize="9.5" textAnchor="middle" fontFamily="JetBrains Mono Variable, monospace" letterSpacing="0.1em">
        {xLabel}
      </text>
      <text x={12} y={T + ph / 2} fill="rgba(255,255,255,0.35)" fontSize="9.5" textAnchor="middle" transform={`rotate(-90 12 ${T + ph / 2})`} fontFamily="JetBrains Mono Variable, monospace" letterSpacing="0.1em">
        {yLabel}
      </text>
      {series.map((s) => (
        <g key={s.name}>
          <path d={path(s.points)} fill="none" stroke={s.color} strokeWidth={s.width ?? 2} strokeDasharray={s.dash} strokeLinejoin="round" strokeLinecap="round" />
          {s.dots && s.points.map(([x, y], i) => <circle key={i} cx={X(x)} cy={Y(y)} r="3" fill={s.color} stroke="rgba(0,0,0,0.5)" strokeWidth="0.8" />)}
        </g>
      ))}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Verification bar chart (ΔE after calibration per patch)              */
/* ------------------------------------------------------------------ */

export interface BarItem {
  label: string;
  value: number;
  color: string;
}

export function DeltaBars({ items, maxLimit, avgLimit }: { items: BarItem[]; maxLimit: number; avgLimit: number }) {
  const W = 560;
  const H = 216;
  const L = 34;
  const R = 10;
  const T = 14;
  const B = 28;
  const pw = W - L - R;
  const ph = H - T - B;
  const peak = Math.max(maxLimit, ...items.map((i) => i.value), 0.1);
  const yMax = Math.min(8, Math.max(maxLimit * 1.15, peak * 1.12));
  const slot = pw / Math.max(items.length, 1);
  const bw = Math.max(3, Math.min(12, slot * 0.62));
  const Y = (v: number) => T + (1 - Math.min(v, yMax) / yMax) * ph;
  const ticks = [0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8].filter((t) => t <= yMax);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label="Color error per verification patch">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={L} y1={Y(t)} x2={W - R} y2={Y(t)} stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
          <text x={L - 8} y={Y(t) + 3} fill="rgba(255,255,255,0.35)" fontSize="9.5" textAnchor="end" fontFamily="JetBrains Mono Variable, monospace">
            {t}
          </text>
        </g>
      ))}
      {/* limit lines */}
      <line x1={L} y1={Y(avgLimit)} x2={W - R} y2={Y(avgLimit)} stroke="rgba(147,184,245,0.5)" strokeWidth="1" strokeDasharray="4 4" />
      <text x={W - R} y={Y(avgLimit) - 5} fill="rgba(147,184,245,0.85)" fontSize="9" textAnchor="end" fontFamily="JetBrains Mono Variable, monospace">
        avg limit {avgLimit.toFixed(1)}
      </text>
      <line x1={L} y1={Y(maxLimit)} x2={W - R} y2={Y(maxLimit)} stroke="rgba(239,195,107,0.55)" strokeWidth="1" strokeDasharray="4 4" />
      <text x={W - R} y={Y(maxLimit) - 5} fill="rgba(239,195,107,0.9)" fontSize="9" textAnchor="end" fontFamily="JetBrains Mono Variable, monospace">
        max limit {maxLimit.toFixed(1)}
      </text>
      {items.map((it, i) => {
        const x = L + i * slot + (slot - bw) / 2;
        const y = Y(it.value);
        const h = Math.max(1.5, T + ph - y);
        const clipped = it.value > yMax;
        return (
          <g key={i}>
            <rect x={x} y={y} width={bw} height={h} rx={Math.min(2.5, bw / 2)} fill={it.color} opacity={0.92}>
              <title>{`${it.label}: ΔE ${it.value.toFixed(2)}`}</title>
            </rect>
            {clipped && <rect x={x} y={T - 6} width={bw} height={3} rx={1.5} fill={it.color} opacity={0.9} />}
          </g>
        );
      })}
      <text x={L} y={H - 8} fill="rgba(255,255,255,0.35)" fontSize="9.5" fontFamily="JetBrains Mono Variable, monospace" letterSpacing="0.08em">
        {items.length} VERIFICATION PATCHES · ΔE*00 AFTER CALIBRATION
      </text>
    </svg>
  );
}
