import { useEffect, useRef, useState } from 'react';
import { previewTables, type LevelCProfile } from '../core/profile';
import sceneUrl from '../assets/sample-scene.jpg?inline';

const W = 960;
const H = 600;
// The painted fallback keeps its own 640 × 400 coordinates and is scaled to W × H.
const FALLBACK_W = 640;
const FALLBACK_H = 400;

/** Fallback scene, drawn only until the photo is ready: sky, lake, meadow, trees, flowers and a person. */
function paintScene(ctx: CanvasRenderingContext2D): void {
  // Sky
  const sky = ctx.createLinearGradient(0, 0, 0, 250);
  sky.addColorStop(0, '#16346e');
  sky.addColorStop(0.45, '#3f76c4');
  sky.addColorStop(0.8, '#8fbce8');
  sky.addColorStop(1, '#ffd9a6');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, 252);

  // Sun glow
  const sun = ctx.createRadialGradient(470, 168, 4, 470, 168, 120);
  sun.addColorStop(0, 'rgba(255,250,230,1)');
  sun.addColorStop(0.18, 'rgba(255,240,190,0.95)');
  sun.addColorStop(0.5, 'rgba(255,210,140,0.35)');
  sun.addColorStop(1, 'rgba(255,200,120,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(330, 30, 290, 290);

  // Clouds
  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  const cloud = (x: number, y: number, s: number) => {
    ctx.beginPath();
    ctx.ellipse(x, y, 46 * s, 14 * s, 0, 0, Math.PI * 2);
    ctx.ellipse(x + 30 * s, y - 9 * s, 30 * s, 13 * s, 0, 0, Math.PI * 2);
    ctx.ellipse(x - 32 * s, y - 5 * s, 26 * s, 11 * s, 0, 0, Math.PI * 2);
    ctx.fill();
  };
  cloud(120, 70, 1.1);
  cloud(285, 52, 0.8);
  cloud(560, 92, 0.95);
  cloud(60, 122, 0.7);

  // Mountains
  ctx.fillStyle = '#2b3560';
  ctx.beginPath();
  ctx.moveTo(0, 232);
  ctx.lineTo(70, 190);
  ctx.lineTo(140, 214);
  ctx.lineTo(220, 168);
  ctx.lineTo(300, 214);
  ctx.lineTo(380, 186);
  ctx.lineTo(460, 224);
  ctx.lineTo(540, 196);
  ctx.lineTo(640, 226);
  ctx.lineTo(640, 252);
  ctx.lineTo(0, 252);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#3b4a86';
  ctx.beginPath();
  ctx.moveTo(0, 244);
  ctx.lineTo(90, 222);
  ctx.lineTo(180, 238);
  ctx.lineTo(260, 216);
  ctx.lineTo(350, 242);
  ctx.lineTo(450, 230);
  ctx.lineTo(560, 244);
  ctx.lineTo(640, 236);
  ctx.lineTo(640, 256);
  ctx.lineTo(0, 256);
  ctx.closePath();
  ctx.fill();

  // Lake
  const lake = ctx.createLinearGradient(0, 252, 0, 306);
  lake.addColorStop(0, '#7fb0e6');
  lake.addColorStop(0.35, '#3f6db5');
  lake.addColorStop(1, '#152a52');
  ctx.fillStyle = lake;
  ctx.fillRect(0, 252, W, 56);
  for (let i = 0; i < 9; i++) {
    const w = 54 - i * 4.5;
    ctx.globalAlpha = 0.85 - i * 0.08;
    ctx.fillStyle = 'rgba(255,236,190,1)';
    ctx.fillRect(470 - w / 2, 256 + i * 5.6, w, 2.6);
  }
  ctx.globalAlpha = 1;

  // Meadow
  const grass = ctx.createLinearGradient(0, 304, 0, 372);
  grass.addColorStop(0, '#5f9a3a');
  grass.addColorStop(0.55, '#2f6b2c');
  grass.addColorStop(1, '#173d1c');
  ctx.fillStyle = grass;
  ctx.fillRect(0, 304, W, 68);

  // Trees with deep shadow
  const tree = (x: number, y: number, r: number, c1: string, c2: string) => {
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r * 1.15);
    g.addColorStop(0, c1);
    g.addColorStop(1, c2);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  ctx.fillStyle = '#2a1c12';
  ctx.fillRect(50, 300, 10, 40);
  tree(55, 276, 46, '#4f9a3c', '#11331a');
  ctx.fillStyle = '#241810';
  ctx.fillRect(585, 296, 12, 46);
  tree(591, 270, 54, '#4a9538', '#0e2c17');

  // Flowers
  const dots: Array<[number, number, string]> = [
    [180, 330, '#e23b2e'],
    [212, 345, '#f4c430'],
    [245, 318, '#ffffff'],
    [285, 352, '#e23b2e'],
    [330, 336, '#f4c430'],
    [392, 356, '#e866a8'],
    [430, 322, '#ffffff'],
    [470, 360, '#e23b2e'],
    [520, 340, '#f4c430'],
    [548, 364, '#e866a8'],
  ];
  for (const [x, y, c] of dots) {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(x, y, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath();
    ctx.ellipse(x + 2.5, y + 4, 3.6, 1.2, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Person: red jacket, skin tone, dark hair, white collar
  ctx.fillStyle = '#b7352a';
  ctx.beginPath();
  ctx.moveTo(120, 300);
  ctx.quadraticCurveTo(132, 240, 168, 236);
  ctx.quadraticCurveTo(206, 240, 218, 300);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#e8b08c';
  ctx.beginPath();
  ctx.ellipse(168, 214, 25, 29, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#2c1b12';
  ctx.beginPath();
  ctx.ellipse(168, 196, 27, 16, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f2f2f2';
  ctx.beginPath();
  ctx.moveTo(160, 240);
  ctx.lineTo(176, 240);
  ctx.lineTo(168, 262);
  ctx.closePath();
  ctx.fill();
}

/** Bottom strip: gray steps and colour bars so the comparison also shows neutrals and primaries. */
function paintStrip(ctx: CanvasRenderingContext2D): void {
  const stripH = 34;
  const top = H - stripH;
  const pad = 8;
  const gap = 4;
  ctx.fillStyle = 'rgba(6, 6, 8, 0.92)';
  ctx.fillRect(0, top, W, stripH);

  const steps = 5;
  const mid = Math.round(W / 2);
  const sw = (mid - pad * 2 - gap * (steps - 1)) / steps;
  for (let i = 0; i < steps; i++) {
    const v = Math.round((i / (steps - 1)) * 255);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(pad + i * (sw + gap), top + 5, sw, stripH - 10);
  }

  const bars = ['#e02020', '#20c040', '#2040e0', '#20c8d0', '#d820c0', '#f0d020'];
  const bw = (W - mid - pad * 2 - gap * (bars.length - 1)) / bars.length;
  bars.forEach((c, i) => {
    ctx.fillStyle = c;
    ctx.fillRect(mid + pad + i * (bw + gap), top + 5, bw, stripH - 10);
  });
}

/**
 * Split preview: left side shows the picture as the display shows it now (measured
 * tone response), right side shows it with the tone correction applied. The photo
 * (two classic cars by a mountain lake, film look) is embedded as a data URL.
 */
export function SamplePreview({ profile }: { profile: LevelCProfile }) {
  const beforeRef = useRef<HTMLCanvasElement>(null);
  const afterRef = useRef<HTMLCanvasElement>(null);
  const photoRef = useRef<HTMLImageElement | null>(null);
  const [photoReady, setPhotoReady] = useState(false);
  const [split, setSplit] = useState(50);

  useEffect(() => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      photoRef.current = img;
      setPhotoReady(true);
    };
    img.src = sceneUrl;
    return () => {
      img.onload = null;
    };
  }, []);

  useEffect(() => {
    const src = document.createElement('canvas');
    src.width = W;
    src.height = H;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    if (!sctx) return;
    const photo = photoRef.current;
    if (photo) {
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(photo, 0, 0, W, H);
    } else {
      const fb = document.createElement('canvas');
      fb.width = FALLBACK_W;
      fb.height = FALLBACK_H;
      const fctx = fb.getContext('2d');
      if (!fctx) return;
      paintScene(fctx);
      sctx.drawImage(fb, 0, 0, W, H);
    }
    paintStrip(sctx);
    const img = sctx.getImageData(0, 0, W, H);
    const { before, after } = previewTables(profile);
    const b = new ImageData(new Uint8ClampedArray(img.data), W, H);
    const a = new ImageData(new Uint8ClampedArray(img.data), W, H);
    const px = img.data;
    for (let i = 0; i < px.length; i += 4) {
      // Per-channel tables: before = measured response of R, G and B; after = target response.
      b.data[i] = before[0][px[i]];
      b.data[i + 1] = before[1][px[i + 1]];
      b.data[i + 2] = before[2][px[i + 2]];
      a.data[i] = after[0][px[i]];
      a.data[i + 1] = after[1][px[i + 1]];
      a.data[i + 2] = after[2][px[i + 2]];
    }
    beforeRef.current?.getContext('2d')?.putImageData(b, 0, 0);
    afterRef.current?.getContext('2d')?.putImageData(a, 0, 0);
  }, [profile, photoReady]);

  return (
    <div className="sp-wrap">
      <div className="sp-frame">
        <canvas ref={afterRef} width={W} height={H} className="sp-canvas" />
        <canvas
          ref={beforeRef}
          width={W}
          height={H}
          className="sp-canvas sp-top"
          style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
        />
        <span className="sp-tag" style={{ left: 12 }}>
          Before · as measured
        </span>
        <span className="sp-tag right" style={{ right: 12 }}>
          After · with profile
        </span>
        <span className="sp-divider" style={{ left: `${split}%` }} />
      </div>
      <label className="sp-slider">
        <span>Drag to compare</span>
        <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} aria-label="Before and after split" />
        <span className="mono">{split}% before</span>
      </label>
    </div>
  );
}
