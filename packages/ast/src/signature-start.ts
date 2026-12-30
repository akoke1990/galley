import type { BrandBook, ModuleDef, RichBlock, Run } from './schema.js';

/** Contrast with white, as WCAG 2 defines it. */
const onWhite = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
};
/** One plain part for a library that has nothing for signatures: who someone is and how to reach them, in the Brand Book's own font and darkest color. */
export function plainSignature(key: string, brand: BrandBook): ModuleDef {
  const ink = brand.palette.map((c) => c.hex).sort((a, b) => onWhite(b) - onWhite(a))[0]!, color = onWhite(ink) >= 4.5 ? { color: ink } : {};
  const link = (text: string, url: string): Run => ({ text, link: { url } }), line = (...runs: Run[]): RichBlock => ({ type: 'paragraph', runs });
  const text = (id: number, name: string, fontSize: number, ...content: RichBlock[]) => ({ id, type: 'text' as const, name, content, style: { ...color, fontSize, lineHeight: 1.5 }, guardrails: { maxChars: 500 }, visible: true });
  return {
    key, name: 'Contact details', category: 'Signature', rationale: 'Name, job title, phone and email. A line nobody filled in disappears.', role: 'content', channels: ['signature'], version: 1, updatePolicy: 'optional', style: { paddingY: 0, paddingX: 0 }, variations: [],
    rows: [{ columns: [{ width: 100, elements: [
      text(1, 'Name', 16, line({ text: '{{person.name}}', bold: true })),
      text(2, 'Details', 13, line({ text: '{{person.title}}' }), line(link('{{person.phone}}', 'tel:{{person.phone}}')), line(link('{{person.email}}', 'mailto:{{person.email}}'))),
    ] }] }],
  };
}
