/**
 * Display colour anchors: EDID chromaticity and factory ICC profiles.
 *
 * The phone camera alone cannot supply trustworthy absolute colour for an
 * OLED (its Camera2 factory matrices are generic sRGB matrices on the Pixel 7a
 * and spectral mismatch is large). The honest Level B design anchors the
 * camera to a *device-specific display model* that already exists on the PC:
 *
 *  - the panel EDID (nominal primaries + white, always available), and
 *  - the factory ICC profile (measured primaries, chromatic adaptation and the
 *    `lumi` white-luminance tag, when present).
 *
 * The camera then measures how the display currently behaves relative to that
 * anchor. Everything here is pure byte parsing so it can be unit tested with
 * synthetic profiles and EDIDs.
 */
import { matInv, matVec, type Mat3, type Vec3 } from './math';
import { rgbToXyzMatrix, XYZtoXy, type XY } from './color';
import { TARGETS } from './targets';

export interface AnchorPrimaries {
  red: XY;
  green: XY;
  blue: XY;
}

export interface DisplayAnchor {
  /** 'icc' = measured profile used; 'edid' = nominal EDID only; 'icc+edid' = profile plus EDID name; 'assumed' = no factory data, standard primaries assumed. */
  source: 'icc' | 'edid' | 'icc+edid' | 'assumed';
  /** Human-readable provenance for the report/UI. */
  sourceLabel: string;
  /** True when the primaries are nominal EDID values rather than a measured ICC. */
  nominal: boolean;
  primaries: AnchorPrimaries;
  white: XY;
  /** White luminance in cd/m² from the ICC lumi tag, or null when unknown. */
  whiteLuminanceNits: number | null;
  profileName: string | null;
  edidName: string | null;
  iccFileName: string | null;
  warnings: string[];
}

export interface EdidInfo {
  name: string | null;
  primaries: AnchorPrimaries;
  white: XY;
}

export interface IccColourInfo {
  description: string | null;
  fileName: string | null;
  /** D50-adapted primary XYZ columns from rXYZ/gXYZ/bXYZ. */
  primariesD50: AnchorPrimaries & { redXyz: Vec3; greenXyz: Vec3; blueXyz: Vec3 };
  whiteD50: Vec3;
  chad: Mat3 | null;
  luminanceNits: number | null;
}

/* ------------------------------------------------------------------ */
/* EDID                                                                 */
/* ------------------------------------------------------------------ */

/**
 * Decode the chromaticity block (bytes 25..34) and monitor name of an EDID.
 *
 * Layout (EDID 1.4): bytes 25-26 pack the two least-significant bits of the
 * eight 10-bit coordinates; bytes 27-34 hold the eight most-significant bytes
 * in the order Rx, Ry, Gx, Gy, Bx, By, Wx, Wy. Returns null when the bytes are
 * not an EDID base block.
 */
export function decodeEdid(edid: Uint8Array | number[] | null | undefined): EdidInfo | null {
  if (!edid || edid.length < 128) return null;
  const b = edid instanceof Uint8Array ? edid : Uint8Array.from(edid);
  // EDID header: 00 FF FF FF FF FF FF 00
  if (b[0] !== 0x00 || b[1] !== 0xff || b[2] !== 0xff || b[3] !== 0xff ||
      b[4] !== 0xff || b[5] !== 0xff || b[6] !== 0xff || b[7] !== 0x00) {
    return null;
  }
  const coord = (msb: number, lsb: number, shift: number): number =>
    ((msb << 2) | ((lsb >> shift) & 0x3)) / 1024;

  const primaries: AnchorPrimaries = {
    red: { x: coord(b[27], b[25], 6), y: coord(b[28], b[25], 4) },
    green: { x: coord(b[29], b[25], 2), y: coord(b[30], b[25], 0) },
    blue: { x: coord(b[31], b[26], 6), y: coord(b[32], b[26], 4) },
  };
  const white: XY = { x: coord(b[33], b[26], 2), y: coord(b[34], b[26], 0) };

  // Reject implausible chromaticities (a malformed/extension block).
  const all = [
    primaries.red.x, primaries.red.y, primaries.green.x, primaries.green.y,
    primaries.blue.x, primaries.blue.y, white.x, white.y,
  ];
  if (all.some((v) => !(v > 0.001 && v < 0.999))) return null;

  // Monitor descriptors: tag FC = monitor name, FE = unspecified ASCII text
  // (some panels put the model string in FE), in the four 18-byte slots.
  let name: string | null = null;
  let text: string | null = null;
  for (const off of [54, 72, 90, 108]) {
    if (off + 18 > b.length) break;
    if (b[off] === 0 && b[off + 1] === 0 && b[off + 2] === 0 && (b[off + 3] === 0xfc || b[off + 3] === 0xfe)) {
      let s = '';
      for (let i = off + 5; i < off + 18; i++) {
        const c = b[i];
        if (c === 0x0a || c === 0x00) break;
        if (c >= 0x20 && c < 0x7f) s += String.fromCharCode(c);
      }
      s = s.trim();
      if (!s) continue;
      if (b[off + 3] === 0xfc) name = s;
      else if (!text) text = s;
    }
  }
  return { name: name ?? text, primaries, white };
}

/* ------------------------------------------------------------------ */
/* ICC profile                                                          */
/* ------------------------------------------------------------------ */

function s15Fixed16(v: number): number {
  return v / 65536;
}

function readS15Fixed16At(b: Uint8Array, off: number): number {
  const i = (b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3];
  // Signed 32-bit.
  return s15Fixed16(i | 0);
}

function readU32(b: Uint8Array, off: number): number {
  return ((b[off] << 24) >>> 0) + (b[off + 1] << 16) + (b[off + 2] << 8) + b[off + 3];
}

function readXyzTag(b: Uint8Array, off: number, size: number): Vec3 | null {
  if (size < 20 || off + 20 > b.length) return null;
  // 'XYZ ' type signature at off..off+3.
  if (b[off] !== 0x58 || b[off + 1] !== 0x59 || b[off + 2] !== 0x5a || b[off + 3] !== 0x20) return null;
  return [
    readS15Fixed16At(b, off + 8),
    readS15Fixed16At(b, off + 12),
    readS15Fixed16At(b, off + 16),
  ];
}

/** Parse the colour tags of a monitor RGB ICC profile. Returns null if not a usable RGB monitor profile. */
export function parseIccProfile(bytes: Uint8Array | ArrayBuffer | null | undefined, fileName?: string): IccColourInfo | null {
  if (!bytes) return null;
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 132) return null;
  // 'acsp' signature at bytes 36..39.
  if (b[36] !== 0x61 || b[37] !== 0x63 || b[38] !== 0x73 || b[39] !== 0x70) return null;

  const tagCount = readU32(b, 128);
  if (tagCount > 200) return null;
  const tags = new Map<string, { off: number; size: number }>();
  for (let i = 0; i < tagCount; i++) {
    const entry = 132 + i * 12;
    if (entry + 12 > b.length) break;
    const sig = String.fromCharCode(b[entry], b[entry + 1], b[entry + 2], b[entry + 3]);
    const off = readU32(b, entry + 4);
    const size = readU32(b, entry + 8);
    if (off > 0 && size > 0 && off + size <= b.length) tags.set(sig, { off, size });
  }

  const rT = tags.get('rXYZ');
  const gT = tags.get('gXYZ');
  const bT = tags.get('bXYZ');
  const wT = tags.get('wtpt');
  if (!rT || !gT || !bT || !wT) return null;
  const rXyz = readXyzTag(b, rT.off, rT.size);
  const gXyz = readXyzTag(b, gT.off, gT.size);
  const bXyz = readXyzTag(b, bT.off, bT.size);
  const whiteD50 = readXyzTag(b, wT.off, wT.size);
  if (!rXyz || !gXyz || !bXyz || !whiteD50) return null;

  // Device class / colour space: only accept monitor RGB profiles.
  const deviceClass = String.fromCharCode(b[12], b[13], b[14], b[15]);
  const colorSpace = String.fromCharCode(b[16], b[17], b[18], b[19]);
  if (deviceClass !== 'mntr' || colorSpace !== 'RGB ') return null;

  let chad: Mat3 | null = null;
  const chadT = tags.get('chad');
  if (chadT && chadT.size >= 44) {
    const m: number[] = [];
    for (let i = 0; i < 9; i++) m.push(readS15Fixed16At(b, chadT.off + 8 + i * 4));
    chad = m as Mat3;
  }

  let luminanceNits: number | null = null;
  const lumiT = tags.get('lumi');
  if (lumiT) {
    const lumi = readXyzTag(b, lumiT.off, lumiT.size);
    if (lumi && Number.isFinite(lumi[1]) && lumi[1] > 1 && lumi[1] < 100000) luminanceNits = lumi[1];
  }

  let description: string | null = null;
  const descT = tags.get('desc');
  if (descT && descT.size >= 12) {
    const type = String.fromCharCode(b[descT.off], b[descT.off + 1], b[descT.off + 2], b[descT.off + 3]);
    if (type === 'desc') {
      const len = readU32(b, descT.off + 8);
      if (len > 0 && len < 512 && descT.off + 12 + len <= b.length) {
        let s = '';
        for (let i = 0; i < len - 1; i++) s += String.fromCharCode(b[descT.off + 12 + i]);
        description = s.trim() || null;
      }
    }
    // 'mluc' (v4) descriptions are UTF-16BE; the file name is a fine fallback.
  }

  return {
    description,
    fileName: fileName ?? null,
    primariesD50: {
      red: XYZtoXy(rXyz),
      green: XYZtoXy(gXyz),
      blue: XYZtoXy(bXyz),
      redXyz: rXyz,
      greenXyz: gXyz,
      blueXyz: bXyz,
    },
    whiteD50,
    chad,
    luminanceNits,
  };
}

/** Undo the profile's chromatic adaptation to recover native display XYZ/xy. */
export function iccNativeAnchor(icc: IccColourInfo): { primaries: AnchorPrimaries; white: XY } {
  if (!icc.chad) {
    return {
      primaries: { red: icc.primariesD50.red, green: icc.primariesD50.green, blue: icc.primariesD50.blue },
      white: XYZtoXy(icc.whiteD50),
    };
  }
  const inv = matInv(icc.chad);
  const native = (xyz: Vec3): XY => XYZtoXy(matVec(inv, xyz));
  return {
    primaries: {
      red: native(icc.primariesD50.redXyz),
      green: native(icc.primariesD50.greenXyz),
      blue: native(icc.primariesD50.blueXyz),
    },
    white: native(icc.whiteD50),
  };
}

/* ------------------------------------------------------------------ */
/* Selection                                                            */
/* ------------------------------------------------------------------ */

export interface AnchorCandidate {
  edid?: Uint8Array | null;
  icc?: { bytes: Uint8Array; fileName?: string; modifiedMs?: number } | null;
}

/**
 * Build the best available anchor. An ICC is preferred (it is a measured
 * profile and carries luminance); EDID supplies the name and a fallback.
 */
export function buildDisplayAnchor(candidate: AnchorCandidate): DisplayAnchor | null {
  const edid = decodeEdid(candidate.edid);
  const icc = candidate.icc ? parseIccProfile(candidate.icc.bytes, candidate.icc.fileName) : null;
  const warnings: string[] = [];

  if (icc) {
    const native = iccNativeAnchor(icc);
    const name = edid?.name ?? null;
    return {
      source: edid ? 'icc+edid' : 'icc',
      sourceLabel: `Factory ICC profile${icc.description ? ` “${icc.description}”` : ''}${icc.fileName ? ` (${icc.fileName})` : ''}${name ? ` · panel ${name}` : ''}`,
      nominal: false,
      primaries: native.primaries,
      white: native.white,
      whiteLuminanceNits: icc.luminanceNits,
      profileName: icc.description,
      edidName: name,
      iccFileName: icc.fileName ?? null,
      warnings,
    };
  }

  if (edid) {
    warnings.push('No readable factory ICC profile was used; primaries come from EDID (nominal panel data, not a unit measurement) and no luminance anchor is available.');
    return {
      source: 'edid',
      sourceLabel: `Display EDID${edid.name ? ` (${edid.name})` : ''}`,
      nominal: true,
      primaries: edid.primaries,
      white: edid.white,
      whiteLuminanceNits: null,
      profileName: null,
      edidName: edid.name,
      iccFileName: null,
      warnings,
    };
  }

  return null;
}

/**
 * Fallback anchor when the display has no factory ICC profile and no usable
 * EDID. The estimate still runs: the target primaries and white point are
 * used as a labelled assumption, and every report says so.
 */
export function assumedAnchor(targetId = 'srgb'): DisplayAnchor {
  const target = TARGETS.find((t) => t.id === targetId && !t.hdr) ?? TARGETS[0];
  return {
    source: 'assumed',
    sourceLabel: `No factory profile or EDID found — assuming the ${target.name} primaries and ${target.whiteName} white`,
    nominal: true,
    primaries: { red: target.primaries.red, green: target.primaries.green, blue: target.primaries.blue },
    white: target.white,
    whiteLuminanceNits: null,
    profileName: null,
    edidName: null,
    iccFileName: null,
    warnings: [
      `No factory ICC profile or EDID was found for this display. The colour estimate assumes the ${target.name} primaries and ${target.whiteName} white; absolute gamut and white claims carry extra uncertainty.`,
    ],
  };
}

/** Profiles this app writes itself: tone-only with assumed primaries, never a colourimetric anchor. */
function isVincentGenerated(fileName: string): boolean {
  return /^vincent[_\-\s]/i.test(fileName) || /^vincent-/i.test(fileName);
}

/**
 * Pick the ICC that best matches an EDID monitor name from several candidates.
 * Factory/measured profiles are preferred over profiles this app generated
 * (which carry assumed primaries); among otherwise equal profiles the one with
 * a luminance tag and the newest file wins. Returns null when none parses.
 */
export function selectIccForEdid(
  files: Array<{ bytes: Uint8Array; fileName: string; modifiedMs?: number }>,
  edidName: string | null,
): { bytes: Uint8Array; fileName: string; modifiedMs?: number } | null {
  const parsed = files
    .map((f) => ({ f, info: parseIccProfile(f.bytes, f.fileName) }))
    .filter((x): x is { f: (typeof files)[number]; info: NonNullable<ReturnType<typeof parseIccProfile>> } => x.info !== null);
  if (parsed.length === 0) return null;

  const factory = parsed.filter(({ f }) => !isVincentGenerated(f.fileName));
  const pool = factory.length > 0 ? factory : parsed;

  if (edidName) {
    const token = edidName.replace(/[\s-]+/g, '').toUpperCase();
    const short = token.length > 8 ? token.slice(0, 8) : token;
    if (short.length >= 5) {
      const hit = pool.find(({ f, info }) => {
        const hay = `${f.fileName} ${info.description ?? ''}`.replace(/[\s-]+/g, '').toUpperCase();
        return hay.includes(short);
      });
      if (hit) return hit.f;
    }
  }

  const ranked = [...pool].sort((a, b) => {
    const la = a.info.luminanceNits != null ? 1 : 0;
    const lb = b.info.luminanceNits != null ? 1 : 0;
    if (la !== lb) return lb - la;
    return (b.f.modifiedMs ?? 0) - (a.f.modifiedMs ?? 0);
  });
  return ranked[0].f;
}

/**
 * Reference XYZ columns (white-normalized) for an anchor, via the standard
 * primaries/white matrix. Columns 0..2 are R/G/B XYZ with Y scaled so their
 * sum is the anchor white.
 */
export function anchorPrimaryXyz(anchor: DisplayAnchor): { red: Vec3; green: Vec3; blue: Vec3; white: Vec3 } {
  const m = rgbToXyzMatrix({
    red: anchor.primaries.red,
    green: anchor.primaries.green,
    blue: anchor.primaries.blue,
    white: anchor.white,
  });
  const white: Vec3 = [m[0] + m[1] + m[2], m[3] + m[4] + m[5], m[6] + m[7] + m[8]];
  return {
    red: [m[0], m[3], m[6]],
    green: [m[1], m[4], m[7]],
    blue: [m[2], m[5], m[8]],
    white,
  };
}

/** Wire shape returned by the Electron display-anchor helper. */
export interface AnchorDiscovery {
  ok: boolean;
  error?: string;
  activeProfiles?: string[] | null;
  defaultProfile?: string | null;
  edids?: Array<{ manufacturer?: string; instance?: string; name?: string; hex?: string }> | null;
  profiles?: Array<{
    fileName?: string;
    path?: string;
    modifiedMs?: number;
    active?: boolean;
    nameMatch?: boolean;
    base64?: string;
  }> | null;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Convert the Electron discovery payload into a chosen anchor. The first
 * EDID with a valid header is used (the helper enumerates the active display
 * keys); ICC profiles are parsed and the one matching the EDID panel name is
 * preferred. Returns null only when no usable EDID exists.
 */
export function anchorFromDiscovery(discovery: AnchorDiscovery): DisplayAnchor | null {
  const edids = Array.isArray(discovery.edids) ? discovery.edids : [];
  const profiles = Array.isArray(discovery.profiles) ? discovery.profiles : [];

  let edidBytes: Uint8Array | null = null;
  let edidName: string | null = null;
  for (const e of edids) {
    if (!e?.hex) continue;
    const bytes = hexToBytes(e.hex);
    const info = decodeEdid(bytes);
    if (info) {
      edidBytes = bytes;
      // The PowerShell helper also extracts the name; use it if the byte scan misses.
      edidName = info.name ?? (typeof e.name === 'string' && e.name.trim() ? e.name.trim() : null);
      break;
    }
  }

  const iccFiles = profiles
    .filter((p): p is { fileName: string; base64: string; modifiedMs?: number } =>
      !!p && typeof p.fileName === 'string' && typeof p.base64 === 'string' && p.base64.length > 0)
    .map((p) => ({
      fileName: p.fileName,
      modifiedMs: p.modifiedMs,
      bytes: base64ToBytes(p.base64),
    }));

  const chosen = selectIccForEdid(iccFiles, edidName);
  return buildDisplayAnchor({ edid: edidBytes, icc: chosen ? { bytes: chosen.bytes, fileName: chosen.fileName, modifiedMs: chosen.modifiedMs } : null });
}
