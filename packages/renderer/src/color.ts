/** Color math for simulated dark modes. Works on values, so images are never inverted. */
type Rgb = [number, number, number];
const NAMED: Record<string, Rgb> = { white: [255, 255, 255], black: [0, 0, 0], gray: [128, 128, 128], grey: [128, 128, 128], silver: [192, 192, 192], red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255], navy: [0, 0, 128], yellow: [255, 255, 0], orange: [255, 165, 0] };
export function parse(c: string): Rgb | null {
  const s = c.trim().toLowerCase(), x = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s)?.[1];
  if (x) { const f = x.length === 3 ? [...x].map((d) => d + d).join('') : x; return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)) as Rgb; }
  const r = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(s);
  return r ? [Number(r[1]), Number(r[2]), Number(r[3])] : NAMED[s] ?? null;
}
const hex = (c: Rgb) => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
const lightness = ([r, g, b]: Rgb) => (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
/** Flips HSL lightness and keeps hue. Pure white lands on a dark gray, as clients do. */
function flip(c: Rgb): Rgb {
  const l = lightness(c), target = 0.09 + (1 - l) * 0.86, [r, g, b] = c.map((v) => v / 255) as Rgb;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const q = (1 - Math.abs(2 * target - 1)) * s, x = q * (1 - Math.abs((h % 2) - 1)), m = target - q / 2;
  const t: Rgb = h < 1 ? [q, x, 0] : h < 2 ? [x, q, 0] : h < 3 ? [0, q, x] : h < 4 ? [0, x, q] : h < 5 ? [x, 0, q] : [q, 0, x];
  return t.map((v) => (v + m) * 255) as Rgb;
}
/** Full: everything flips. Partial: only light backgrounds and dark text flip. */
export function darken(color: string, role: 'text' | 'background', mode: 'full' | 'partial'): string | null {
  const c = parse(color);
  if (!c) return null;
  if (mode === 'partial' && (role === 'background' ? lightness(c) < 0.6 : lightness(c) > 0.5)) return null;
  return hex(flip(c));
}
