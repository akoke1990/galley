/** WCAG 2.x relative luminance and contrast. */
export function parseColor(c: string | undefined): [number, number, number] | null {
  if (!c) return null;
  const s = c.trim().toLowerCase();
  if (s === 'white') return [255, 255, 255];
  if (s === 'black') return [0, 0, 0];
  const x = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s)?.[1];
  if (x) {
    const f = x.length === 3 ? [...x].map((d) => d + d).join('') : x;
    return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)) as [number, number, number];
  }
  const r = /^rgb\(\s*(\d+)[, ]+(\d+)[, ]+(\d+)\s*\)$/.exec(s);
  return r ? [Number(r[1]), Number(r[2]), Number(r[3])] : null;
}
export function luminance([r, g, b]: [number, number, number]): number {
  const f = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
export function contrast(a: string, b: string): number | null {
  const x = parseColor(a), y = parseColor(b);
  if (!x || !y) return null;
  const [hi, lo] = [luminance(x), luminance(y)].sort((m, n) => n - m) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
/** Large text: 24px and up, or 18.66px and up when bold. */
export const requiredContrast = (px: number, bold: boolean) => (px >= 24 || (bold && px >= 18.66) ? 3 : 4.5);
