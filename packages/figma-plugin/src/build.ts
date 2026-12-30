import { readElement, type PlanNode } from './serialize.js';
import type { Element } from '@galley/ast';
import type { Fonts, Notice } from './types.js';

const rgb = (hex: string): RGB => { const n = parseInt(hex.slice(1), 16); return { r: (n >> 16) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 }; };
const solid = (hex: string): SolidPaint => ({ type: 'SOLID', color: rgb(hex) });
const GENERIC: Record<string, string[]> = { serif: ['Source Serif 4', 'Noto Serif', 'Playfair Display'], 'sans-serif': ['Inter', 'Roboto'], monospace: ['Roboto Mono'] };

export interface FontKit { pick(role: 'heading' | 'body', bold: boolean, italic: boolean): FontName; notices: Notice[]; intent: Fonts }
/** Finds the closest installed font for each brand font and loads the styles Galley uses. */
export async function loadFonts(fonts: Fonts): Promise<FontKit> {
  const available = new Map<string, Set<string>>();
  for (const { fontName } of await figma.listAvailableFontsAsync()) { const s = available.get(fontName.family) ?? new Set<string>(); s.add(fontName.style); available.set(fontName.family, s); }
  const names = [...available.keys()], notices: Notice[] = [], chosen = {} as Record<'heading' | 'body', string>;
  for (const role of ['heading', 'body'] as const) {
    const stack = fonts[role].split(',').map((f) => f.trim().replace(/^["']|["']$/g, '')), wanted = [...stack.flatMap((f) => GENERIC[f.toLowerCase()] ?? [f]), 'Inter'];
    const hit = wanted.map((w) => names.find((n) => n.toLowerCase() === w.toLowerCase())).find(Boolean) ?? names[0];
    if (!hit) throw new Error('Figma reported no fonts.');
    chosen[role] = hit;
    if (hit.toLowerCase() !== stack[0]!.toLowerCase()) notices.push({ level: 'info', message: `${stack[0]} isn't available in Figma, so ${role} text is shown in ${hit}. The email still uses ${stack[0]}.` });
  }
  const pick = (role: 'heading' | 'body', bold: boolean, italic: boolean): FontName => {
    const family = chosen[role], styles = available.get(family)!;
    const order = bold && italic ? ['Bold Italic', 'BoldItalic', 'Bold', 'Italic'] : bold ? ['Bold', 'Semi Bold', 'SemiBold'] : italic ? ['Italic', 'Regular Italic'] : ['Regular', 'Book', 'Medium'];
    return { family, style: order.find((s) => styles.has(s)) ?? (styles.has('Regular') ? 'Regular' : [...styles][0]!) };
  };
  const need = new Map<string, FontName>();
  for (const role of ['heading', 'body'] as const) for (const b of [false, true]) for (const i of [false, true]) { const f = pick(role, b, i); need.set(`${f.family}/${f.style}`, f); }
  await Promise.all([...need.values()].map((f) => figma.loadFontAsync(f)));
  return { pick, notices, intent: fonts };
}

type Built = FrameNode | TextNode | RectangleNode;
/** Creates layers from a plan. Children are appended before "fill" sizing, which Figma requires. */
export function build(plan: PlanNode, kit: FontKit, images: Record<string, string>): Built {
  const tag = (n: Built) => { n.name = plan.name; for (const k of Object.keys(plan.data)) n.setPluginData(k, plan.data[k]!); };
  if (plan.k === 'text') {
    const t = figma.createText();
    tag(t);
    t.fontName = kit.pick(plan.font, false, false);
    t.characters = plan.runs.map((r) => r.text).join('');
    t.fontSize = plan.size;
    t.lineHeight = { unit: 'PERCENT', value: plan.lineHeight * 100 };
    t.textAlignHorizontal = plan.align === 'center' ? 'CENTER' : plan.align === 'right' ? 'RIGHT' : 'LEFT';
    t.setPluginData('font', kit.intent[plan.font]);
    let at = 0;
    for (const r of plan.runs) {
      const end = at + r.text.length;
      if (end > at) {
        t.setRangeFontName(at, end, kit.pick(plan.font, plan.font === 'heading' || Boolean(r.bold), Boolean(r.italic)));
        t.setRangeFills(at, end, [solid(r.color)]);
        if (r.url) t.setRangeHyperlink(at, end, { type: 'URL', value: r.url });
        if (r.underline) t.setRangeTextDecoration(at, end, 'UNDERLINE');
      }
      at = end;
    }
    if (plan.list && at) t.setRangeListOptions(0, at, { type: plan.list });
    t.textAutoResize = plan.hug ? 'WIDTH_AND_HEIGHT' : 'HEIGHT';
    return t;
  }
  if (plan.k === 'image' || plan.k === 'rect') {
    const r = figma.createRectangle();
    tag(r);
    if (plan.k === 'image') { const hash = images[plan.src]; r.resize(plan.w, plan.h); r.cornerRadius = plan.radius; r.fills = hash ? [{ type: 'IMAGE', scaleMode: 'FILL', imageHash: hash }] : [solid('#D9DEE5')]; }
    else { r.resize(plan.w ?? 100, plan.h); r.fills = [solid(plan.fill)]; }
    return r;
  }
  const f = figma.createFrame();
  tag(f);
  f.layoutMode = plan.dir === 'V' ? 'VERTICAL' : 'HORIZONTAL';
  f.itemSpacing = plan.gap ?? 0;
  const [top, right, bottom, left] = plan.pad ?? [0, 0, 0, 0];
  f.paddingTop = top; f.paddingRight = right; f.paddingBottom = bottom; f.paddingLeft = left;
  f.fills = plan.fill ? [solid(plan.fill)] : [];
  if (plan.radius !== undefined) f.cornerRadius = plan.radius;
  if (plan.width || plan.height) f.resize(plan.width ?? 100, plan.height ?? 10);
  f.primaryAxisSizingMode = (plan.dir === 'H' ? plan.width : plan.height) ? 'FIXED' : 'AUTO';
  f.counterAxisSizingMode = (plan.dir === 'V' ? plan.width : plan.height) ? 'FIXED' : 'AUTO';
  if (plan.align && plan.dir === 'V') f.counterAxisAlignItems = plan.align === 'center' ? 'CENTER' : plan.align === 'right' ? 'MAX' : 'MIN';
  if (plan.align && plan.dir === 'H') f.primaryAxisAlignItems = plan.align === 'center' ? 'CENTER' : plan.align === 'right' ? 'MAX' : 'MIN';
  for (const c of plan.children) {
    const n = build(c, kit, images);
    f.appendChild(n);
    const fixed = c.k === 'image' || (c.k === 'rect' && Boolean(c.w)) || ((c.k === 'frame' || c.k === 'text') && Boolean(c.hug)) || (c.k === 'frame' && Boolean(c.width));
    if (!fixed) n.layoutSizingHorizontal = 'FILL';
    if (c.k === 'rect' && c.stretchV && plan.dir === 'H') n.layoutSizingVertical = 'FILL';
  }
  if (plan.hidden) f.visible = false;
  return f;
}
/** Records each element as Figma now holds it, then locks what must not change. Run once layout has settled. */
export function seal(root: SceneNode): void {
  if ('children' in root) for (const c of root.children) seal(c);
  if (root.getPluginData('galley') !== 'element') return;
  const el = JSON.parse(root.getPluginData('el')) as Element;
  root.setPluginData('snap', JSON.stringify(readElement(root as FrameNode, el)));
  if (el.guardrails.locked) root.locked = true;
}
