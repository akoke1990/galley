import { esc } from './text.js';

/**
 * Compact, zero-dependency ISO/IEC 18004 QR Code SVG generator.
 * Byte mode, Error Correction Level L, Versions 1–10 (up to 271 UTF-8 bytes).
 */

interface VersionSpec {
  version: number;
  size: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  align: readonly number[];
}

const VERSIONS: readonly VersionSpec[] = [
  { version: 1, size: 21, ecPerBlock: 7, g1Blocks: 1, g1Data: 19, g2Blocks: 0, g2Data: 0, align: [] },
  { version: 2, size: 25, ecPerBlock: 10, g1Blocks: 1, g1Data: 34, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  { version: 3, size: 29, ecPerBlock: 15, g1Blocks: 1, g1Data: 55, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  { version: 4, size: 33, ecPerBlock: 20, g1Blocks: 1, g1Data: 80, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  { version: 5, size: 37, ecPerBlock: 26, g1Blocks: 1, g1Data: 108, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  { version: 6, size: 41, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  { version: 7, size: 45, ecPerBlock: 20, g1Blocks: 2, g1Data: 78, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  { version: 8, size: 49, ecPerBlock: 24, g1Blocks: 2, g1Data: 97, g2Blocks: 0, g2Data: 0, align: [6, 24, 42] },
  { version: 9, size: 53, ecPerBlock: 30, g1Blocks: 2, g1Data: 116, g2Blocks: 0, g2Data: 0, align: [6, 26, 46] },
  { version: 10, size: 57, ecPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 2, g2Data: 69, align: [6, 28, 50] },
];

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

const gfMul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!);

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1]!;
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) rem[j] = rem[j]! ^ gfMul(gen[j + 1]!, factor);
    }
  }
  return rem;
}

function bch(data: number, dataBits: number, poly: number, ecBits: number): number {
  let rem = data << ecBits;
  for (let i = dataBits - 1; i >= 0; i--) {
    if ((rem >> (i + ecBits)) & 1) rem ^= poly << i;
  }
  return (data << ecBits) | rem;
}

const formatBits = (mask: number): number => bch((0b01 << 3) | mask, 5, 0x537, 10) ^ 0x5412;
const versionBits = (version: number): number => bch(version, 6, 0x1f25, 12);

const MASKS: readonly ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function selectVersion(byteLen: number): VersionSpec {
  for (const spec of VERSIONS) {
    const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
    const countBits = spec.version <= 9 ? 8 : 16;
    if (4 + countBits + byteLen * 8 <= totalData * 8) return spec;
  }
  throw new Error(`QR payload is ${byteLen} bytes; maximum supported length is 271 bytes.`);
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
  const countBits = spec.version <= 9 ? 8 : 16;
  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  push(0b0100, 4); // Byte mode
  push(bytes.length, countBits);
  for (const b of bytes) push(b, 8);
  const maxBits = totalData * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(totalData);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]!;
    data[idx++] = b;
  }
  let pad = 0;
  while (idx < totalData) {
    data[idx++] = pad % 2 === 0 ? 0xec : 0x11;
    pad++;
  }

  // Split into blocks & compute Reed-Solomon EC per block
  const blocks: { data: Uint8Array; ec: Uint8Array }[] = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i++) {
    const slice = data.subarray(offset, offset + spec.g1Data);
    blocks.push({ data: slice, ec: rsEncode(slice, spec.ecPerBlock) });
    offset += spec.g1Data;
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const slice = data.subarray(offset, offset + spec.g2Data);
    blocks.push({ data: slice, ec: rsEncode(slice, spec.ecPerBlock) });
    offset += spec.g2Data;
  }

  // Interleave data codewords, then EC codewords
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  const out = new Uint8Array(totalData + blocks.length * spec.ecPerBlock);
  let pos = 0;
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of blocks) if (i < blk.data.length) out[pos++] = blk.data[i]!;
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of blocks) out[pos++] = blk.ec[i]!;
  }
  return out;
}

function writeFormat(grid: Uint8Array, n: number, mask: number): void {
  const fmt = formatBits(mask);
  const bit = (i: number) => (fmt >> i) & 1;
  const set = (r: number, c: number, v: number) => { grid[r * n + c] = v; };
  // Top-left horizontal & vertical strip (bit 14 -> bit 0)
  const tl: readonly [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (let k = 0; k < 15; k++) {
    const [r, c] = tl[k]!;
    set(r, c, bit(14 - k));
  }
  // Bottom-left vertical (bit 14..8) & top-right horizontal (bit 7..0)
  for (let k = 0; k < 7; k++) set(n - 1 - k, 8, bit(14 - k));
  for (let k = 0; k < 8; k++) set(8, n - 8 + k, bit(7 - k));
}

function penalty(grid: Uint8Array, n: number): number {
  let score = 0;
  const at = (r: number, c: number) => grid[r * n + c]!;

  // Rule 1: adjacent runs >= 5 in rows and columns
  for (let r = 0; r < n; r++) {
    let runColor = at(r, 0), runLen = 1;
    for (let c = 1; c < n; c++) {
      const v = at(r, c);
      if (v === runColor) runLen++;
      else { if (runLen >= 5) score += 3 + (runLen - 5); runColor = v; runLen = 1; }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c++) {
    let runColor = at(0, c), runLen = 1;
    for (let r = 1; r < n; r++) {
      const v = at(r, c);
      if (v === runColor) runLen++;
      else { if (runLen >= 5) score += 3 + (runLen - 5); runColor = v; runLen = 1; }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of the same color
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = at(r, c);
      if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) score += 3;
    }
  }

  // Rule 3: 1:1:3:1:1 finder-like patterns with 4 light modules on either side
  const isPat = (get: (i: number) => number, start: number) => {
    const a = get(start) === 1 && get(start + 1) === 0 && get(start + 2) === 1 && get(start + 3) === 1 && get(start + 4) === 1 && get(start + 5) === 0 && get(start + 6) === 1 && get(start + 7) === 0 && get(start + 8) === 0 && get(start + 9) === 0 && get(start + 10) === 0;
    const b = get(start) === 0 && get(start + 1) === 0 && get(start + 2) === 0 && get(start + 3) === 0 && get(start + 4) === 1 && get(start + 5) === 0 && get(start + 6) === 1 && get(start + 7) === 1 && get(start + 8) === 1 && get(start + 9) === 0 && get(start + 10) === 1;
    return a || b;
  };
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n - 11; c++) if (isPat((i) => at(r, i), c)) score += 40;
  }
  for (let c = 0; c < n; c++) {
    for (let r = 0; r <= n - 11; r++) if (isPat((i) => at(i, c), r)) score += 40;
  }

  // Rule 4: dark module balance
  let dark = 0;
  for (let i = 0; i < grid.length; i++) dark += grid[i]!;
  const pct = (dark * 100) / grid.length;
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

/** Encodes UTF-8 data into a QR matrix (0 = light, 1 = dark) of dimension N x N. */
export function buildQrMatrix(data: string): { size: number; version: number; modules: Uint8Array } {
  if (!data) throw new Error('QR data must not be empty.');
  const bytes = new TextEncoder().encode(data);
  const spec = selectVersion(bytes.length);
  const n = spec.size;
  const codewords = encodeCodewords(bytes, spec);

  const base = new Uint8Array(n * n);
  const isFunc = new Uint8Array(n * n);
  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    base[r * n + c] = dark ? 1 : 0;
    isFunc[r * n + c] = 1;
  };

  // Finder patterns + 1-module white separators
  const drawFinder = (tr: number, tc: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dark = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(tr + dr, tc + dc, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= n - 9) || (ar >= n - 9 && ac <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Dark module & reserve format areas
  setFunc(4 * spec.version + 9, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8 * n + i]) setFunc(8, i, false);
    if (!isFunc[i * n + 8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) setFunc(8, n - 8 + i, false);
  for (let i = 0; i < 7; i++) setFunc(n - 7 + i, 8, false);

  // Version info strips for versions 7+
  if (spec.version >= 7) {
    const vb = versionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vb >> i) & 1) === 1;
      const a = Math.floor(i / 3), b = n - 11 + (i % 3);
      setFunc(b, a, dark);
      setFunc(a, b, dark);
    }
  }

  // Place codeword bits in standard zig-zag order
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    // Standard direction: rightmost pair (right = n-1) goes upward; each subsequent pair alternates.
    const pairIdx = Math.floor((n - 1 - (right < 6 ? right + 1 : right)) / 2);
    const goUp = pairIdx % 2 === 0;
    for (let step = 0; step < n; step++) {
      const r = goUp ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunc[r * n + c]) continue;
        const bit = bitIdx < totalBits ? (codewords[bitIdx >> 3]! >> (7 - (bitIdx & 7))) & 1 : 0;
        base[r * n + c] = bit;
        bitIdx++;
      }
    }
  }

  // Try all 8 masks and choose the lowest penalty
  let bestGrid = base;
  let bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    const candidate = new Uint8Array(base);
    const fn = MASKS[m]!;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!isFunc[r * n + c] && fn(r, c)) candidate[r * n + c] = candidate[r * n + c]! ^ 1;
      }
    }
    writeFormat(candidate, n, m);
    const score = penalty(candidate, n);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return { size: n, version: spec.version, modules: bestGrid };
}

export interface QrSvgOptions {
  size?: number;
  fg?: string;
  bg?: string;
}

/** Deterministic, zero-dependency QR Code SVG generator. */
export function renderQrSvg(data: string, opts: QrSvgOptions = {}): string {
  const { size: n, modules } = buildQrMatrix(data);
  const quiet = 4;
  const dim = n + quiet * 2;
  const px = Math.max(32, Math.round(opts.size ?? 160));
  const fg = opts.fg ?? '#000000';
  const bg = opts.bg ?? '#FFFFFF';

  const segments: string[] = [];
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!modules[r * n + c]) { c++; continue; }
      const start = c;
      while (c < n && modules[r * n + c]) c++;
      const run = c - start;
      segments.push(`M${start + quiet} ${r + quiet}h${run}v1h-${run}z`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${px}" height="${px}" role="img" aria-label="QR code"><rect width="${dim}" height="${dim}" fill="${esc(bg)}"/><path d="${segments.join('')}" fill="${esc(fg)}"/></svg>`;
}
