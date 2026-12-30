'use client';
import type { Element, ModuleInstance } from '@galley/ast'; import type { Declined } from '@galley/governance';
import { placeOf } from '@/lib/ops'; import { NotSaved, useSpace } from '../workspace'; import type { Sel } from './canvas';
const PARTS: Partial<Record<Element['type'], string[]>> = {
  text: ['content', 'style.color', 'style.fontSize'],
  button: ['label', 'url', 'style.color', 'style.background'],
  image: ['alt', 'url'],
  form: ['submitLabel', 'style.color', 'style.background'],
  divider: ['style.color'],
  spacer: ['height'],
  social: ['links', 'style.color'],
  callout: ['eyebrow', 'metric', 'body', 'style.color', 'style.background', 'style.accentColor'],
  video: ['thumbnailSrc', 'videoUrl', 'alt', 'playLabel', 'style.buttonColor'],
  table: ['caption', 'headers', 'rows', 'style.color'],
  accordion: ['items', 'style.color'],
}, SETTINGS = ['title', 'subject', 'preheader'];
/** The field in the open panel where a refusal belongs, or null when the panel has none for it. Locked content has no field, because no other value would work. */
export function homeOf(d: Declined, sel: Sel | null, m?: ModuleInstance, el?: Element): string | null {
  if (d.code === 'LOCKED_CONTENT') return null; const at = placeOf(d.path);
  if (!at) { const k = /^settings\.(\w+)/.exec(d.path)?.[1]; return !sel && k && SETTINGS.includes(k) ? k : null; }
  if (!sel || at.moduleId !== sel.moduleId || at.elementId !== sel.elementId) return null;
  if (!el) {
    if (m && !m.variation && (m.backgrounds?.length ?? 0) > 0 && d.path.endsWith('style.background')) return 'style.background';
    if (d.path.endsWith('style.backgroundImage')) return 'style.backgroundImage';
    if (d.path.endsWith('style.borderColor')) return 'style.borderColor';
    return null;
  }
  const tail = d.path.split(`elements.${el.id}.`)[1] ?? ''; return PARTS[el.type]?.find((k) => tail === k || tail.startsWith(`${k}.`)) ?? null;
}
/** What was refused in one field, said right there. Typed words say it at the field that holds them. */
export function Here({ at, sel, m, el, swatches }: { at: string; sel: Sel | null; m?: ModuleInstance; el?: Element; /** The allowed colors stand just below, so they are not repeated. */ swatches?: boolean }) { const { declined } = useSpace(), list = declined.filter((d) => !d.key && homeOf(d, sel, m, el) === at); return list.length ? <NotSaved list={list} swatches={swatches} /> : null; }
