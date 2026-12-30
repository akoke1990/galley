import type { Element, Guardrails } from '@galley/ast';
import type { Declined } from '@galley/governance';
import type { FigmaModuleExport } from './types.js';

/**
 * Instant feedback on the simplest rules. Galley checks every rule again on its server, and that answer wins.
 */
export function precheck(modules: FigmaModuleExport[], find: (order: number, id: number) => Element | undefined, palette: string[], spacing: number[] = []): Declined[] {
  const out: Declined[] = [];
  for (const m of modules) for (const { id, patch } of m.elements) {
    const el = find(m.order, id);
    if (!el) continue;
    const g: Guardrails = el.guardrails, at = (f: string) => `modules.${m.order}.elements.${id}.${f}`;
    const no = (rule: string, field: string, message: string, attempted?: unknown, allowed?: unknown) => out.push({ code: 'GUARDRAIL_VIOLATION', rule, path: at(field), message, attempted, allowed });
    const color = (hex: string | undefined, field: string, subset: string[] | undefined) => {
      const allowed = subset?.length ? subset : palette;
      if (hex && allowed.length && !allowed.some((c) => c.toUpperCase() === hex.toUpperCase())) no('off-palette', field, `${hex} is outside the approved palette.`, hex, allowed);
    };
    const bounds = (text: string | undefined, field: string) => {
      if (text === undefined) return;
      if (g.maxChars && text.length > g.maxChars) no('max-chars', field, `${text.length} characters; the limit is ${g.maxChars}.`, text.length, g.maxChars);
      if (g.minChars && text.length < g.minChars) no('min-chars', field, `${text.length} characters; the minimum is ${g.minChars}.`, text.length, g.minChars);
    };
    const runs = (patch.content ?? []).flatMap((b) => (b.type === 'list' ? b.items.flat() : b.runs));
    const copy = patch.content ? patch.content.map((b) => (b.type === 'list' ? b.items.map((i) => i.map((r) => r.text).join('')).join('\n') : b.runs.map((r) => r.text).join(''))).join('\n') : patch.label;
    bounds(copy, patch.content ? 'content' : 'label');
    bounds(patch.eyebrow, 'eyebrow');
    bounds(patch.metric, 'metric');
    bounds(patch.body, 'body');
    bounds(patch.playLabel, 'playLabel');
    if (patch.links) patch.links.forEach((lnk, i) => { if (lnk.label !== undefined && g.maxChars && lnk.label.length > g.maxChars) no('max-chars', `links.${i}.label`, `${lnk.label.length} characters; the limit is ${g.maxChars}.`, lnk.label.length, g.maxChars); });
    if (patch.alt !== undefined && g.requireAlt && !patch.alt.trim() && !(patch.decorative ?? (el.type === 'image' && el.decorative))) no('alt-required', 'alt', el.type === 'video' ? 'This video needs alternative text.' : 'This image needs alternative text.');
    if (el.type === 'spacer' && patch.height !== undefined) {
      if (patch.height < 4 || patch.height > 160) no('spacing', 'height', `${patch.height}px must be between 4 and 160px.`, patch.height, spacing.length ? spacing : [4, 160]);
      else if (spacing.length && !spacing.includes(patch.height)) no('spacing', 'height', `${patch.height}px is not an approved spacing value. Allowed values: ${spacing.join(', ')}px.`, patch.height, spacing);
    }
    color(patch.style?.color, 'style.color', g.colors);
    color(patch.style?.background, 'style.background', g.backgrounds);
    color(patch.style?.accentColor, 'style.accentColor', g.colors);
    color(patch.style?.buttonColor, 'style.buttonColor', g.backgrounds?.length ? g.backgrounds : g.colors);
    for (const c of new Set(runs.flatMap((r) => r.color ?? []))) color(c, 'content.color', g.colors);
    if (patch.style?.fontSize && g.fontSizes?.length && !g.fontSizes.includes(patch.style.fontSize)) no('font-size', 'style.fontSize', `${patch.style.fontSize}px is not an approved size.`, patch.style.fontSize, g.fontSizes);
    if (patch.style?.iconSize !== undefined && (!Number.isInteger(patch.style.iconSize) || patch.style.iconSize < 16 || patch.style.iconSize > 40)) no('icon-size', 'style.iconSize', `${patch.style.iconSize}px must be an integer between 16 and 40px.`, patch.style.iconSize, [16, 40]);
    if (patch.visible === false && !g.hideable) no('not-hideable', 'visible', `${el.name ?? 'This element'} must stay visible.`);
  }
  return out;
}
