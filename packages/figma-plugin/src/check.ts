import type { Element, Guardrails } from '@galley/ast';
import type { Declined } from '@galley/governance';
import type { FigmaModuleExport } from './types.js';

/**
 * Instant feedback on the simplest rules. Galley checks every rule again on its server, and that answer wins.
 */
export function precheck(modules: FigmaModuleExport[], find: (order: number, id: number) => Element | undefined, palette: string[]): Declined[] {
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
    const runs = (patch.content ?? []).flatMap((b) => (b.type === 'list' ? b.items.flat() : b.runs));
    const copy = patch.content ? patch.content.map((b) => (b.type === 'list' ? b.items.map((i) => i.map((r) => r.text).join('')).join('\n') : b.runs.map((r) => r.text).join(''))).join('\n') : patch.label;
    const field = patch.content ? 'content' : 'label';
    if (copy !== undefined && g.maxChars && copy.length > g.maxChars) no('max-chars', field, `${copy.length} characters; the limit is ${g.maxChars}.`, copy.length, g.maxChars);
    if (copy !== undefined && g.minChars && copy.length < g.minChars) no('min-chars', field, `${copy.length} characters; the minimum is ${g.minChars}.`, copy.length, g.minChars);
    color(patch.style?.color, 'style.color', g.colors);
    color(patch.style?.background, 'style.background', g.backgrounds);
    for (const c of new Set(runs.flatMap((r) => r.color ?? []))) color(c, 'content.color', g.colors);
    if (patch.style?.fontSize && g.fontSizes?.length && !g.fontSizes.includes(patch.style.fontSize)) no('font-size', 'style.fontSize', `${patch.style.fontSize}px is not an approved size.`, patch.style.fontSize, g.fontSizes);
    if (patch.visible === false && !g.hideable) no('not-hideable', 'visible', `${el.name ?? 'This element'} must stay visible.`);
  }
  return out;
}
