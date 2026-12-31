/**
 * Full-screen patch page shown on the display under test.
 * The main process sends one sRGB patch at a time: { r, g, b } in 0..1.
 * Nothing else is drawn. No text, no cursor, no UI.
 */
type Color = { r: number; g: number; b: number };

const api = (window as unknown as { vincent?: { onPatch?: (cb: (c: Color) => void) => () => void; patchReady?: () => void } }).vincent;

const ch = (v: number) => Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 255);

function show(c: Color): void {
  const r = ch(c.r);
  const g = ch(c.g);
  const b = ch(c.b);
  document.documentElement.style.background = `rgb(${r}, ${g}, ${b})`;
  document.body.style.background = `rgb(${r}, ${g}, ${b})`;
  document.body.dataset.rgb = `${r},${g},${b}`;
}

api?.onPatch?.(show);
api?.patchReady?.();
