import { PLATFORM_CODE, TAG } from '@galley/ast';
import type { Dialect } from './dialects.js';

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Copy that happens to contain a platform's own script syntax must reach the inbox as text, never run. */
const defuse = (s: string) => s.replace(PLATFORM_CODE, (c) => `&#${c.charCodeAt(0)};`);
/** The same for a text part, which has no entities: an invisible break stops the code being read as code. Addresses are encoded instead, so they still work. */
export const defusePlain = (s: string) => s.split(/(https?:\/\/\S+)/).map((x, i) => (i % 2 ? x.replace(PLATFORM_CODE, (c) => (c === '#' ? c : encodeURIComponent(c))) : x.replace(PLATFORM_CODE, '$&\u200B').replace(/<(?=\/?[#%@])/g, '<\u200B'))).join('');
/** A picture address for CSS, Outlook's drawing code and HTML attributes alike. Nothing in it can end the value it sits in, or run on a platform. */
export const pictureUrl = (url: string) => defuse(esc(url.replace(/[\s\p{Cc}"'()\\;<>]/gu, (ch) => (/['()]/.test(ch) ? `%${ch.charCodeAt(0).toString(16)}` : encodeURIComponent(ch)))));
/** An address for an HTML attribute. It stays exactly as it is, except that no platform runs anything in it. */
export const srcUrl = (url: string) => defuse(esc(url));
/** A list of fonts for CSS. Only what a font's name can hold is kept, so nothing in it can end the rule, the attribute or the style block it sits in. */
export const fontList = (s: string) => s.replace(/"/g, "'").replace(/[^\p{L}\p{N} ,'._-]/gu, '').trim() || 'sans-serif';

export { TAG };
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
