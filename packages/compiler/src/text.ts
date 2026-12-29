import type { Dialect } from './dialects.js';

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Copy that happens to contain a platform's own script syntax must reach the inbox as text, never run. */
const defuse = (s: string) => s.replace(/\{(?=[{%$#])/g, '&#123;').replace(/%(?=%)|(?<=%)%/g, '&#37;').replace(/%(?=recipient\b|(?:\w+_)?unsubscribe_)/g, '&#37;').replace(/\$(?=[{!a-zA-Z])/g, '&#36;').replace(/#(?=(?:set|if|else|elseif|end|foreach|include|parse|evaluate|macro|define|stop)\b)/g, '&#35;');

/** Canonical personalization tag: {{first_name|there}}. The part after the bar is the fallback. */
export const TAG = /\{\{\s*([A-Za-z_][\w.]*)\s*(?:\|\s*([^{}]*?)\s*)?\}\}/g;
export const PREVIEW_SAMPLE: Record<string, string> = { first_name: 'Jordan', last_name: 'Rivera', advisor_name: 'Sam Okafor', city: 'Boston' };

/** Escapes copy and converts canonical tags for the target. Without a dialect, shows sample values. */
export function renderText(s: string, d?: Dialect, attr = false): string {
  let out = '', at = 0;
  for (const m of s.matchAll(TAG)) {
    out += defuse(esc(s.slice(at, m.index)));
    const [, name, fallback = ''] = m as unknown as [string, string, string?];
    if (name.startsWith('system.')) out += d ? d.system(name.slice(7) as 'unsubscribe' | 'view_in_browser') : `https://preview.galley.invalid/${name.slice(7)}`;
    else out += d ? d.tag(name, fallback, attr) : esc(PREVIEW_SAMPLE[name] ?? (fallback || name));
    at = m.index + m[0].length;
  }
  return out + defuse(esc(s.slice(at)));
}
/** The same line for everyone: each tag becomes its fallback. */
export const generic = (s: string) => s.replace(TAG, (_m, _n, f?: string) => f ?? '').replace(/\s+/g, ' ').trim();
export const plainPreview = (s: string) => s.replace(TAG, (_m, n: string, f?: string) => PREVIEW_SAMPLE[n] ?? (f || n));
