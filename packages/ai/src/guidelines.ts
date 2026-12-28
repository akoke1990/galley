import type { BrandBook } from '@galley/ast';
import { z } from 'zod';
import type { LlmConfig } from './gateway.js';
import { locate } from './review.js';
import { SOURCE_RULE, ask, fence, writerOf, type Writer } from './workspace.js';

export const GUIDELINE_FIELDS = ['palette', 'prohibited', 'preferred', 'voice_description', 'voice_max_exclamations', 'voice_max_sentence_words', 'voice_avoid_all_caps', 'font_heading', 'font_body', 'disclaimer'] as const;
type Field = (typeof GUIDELINE_FIELDS)[number];
/** `quote` is the guideline's own words. `apply` is the edit to make to the Brand Book when a person keeps this item. */
export interface GuidelineItem { id: string; field: Field; label: string; before: string; after: string; quote: string; apply: { path: string; action: 'add' | 'set'; value: unknown } }
export interface GuidelineProposal { items: GuidelineItem[]; /** The whole Brand Book with every item applied, ready to save. */ data: BrandBook; unchanged: number; discarded: { field: string; value: string; why: string }[]; writer: Writer }
const MAX_ITEMS = 120, S = { type: 'string' };
export const GUIDELINE_SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['field', 'name', 'value', 'detail', 'quote'], properties: { field: { type: 'string', enum: [...GUIDELINE_FIELDS] }, name: S, value: S, detail: S, quote: S } } } } };
const Items = z.object({ items: z.array(z.object({ field: z.enum(GUIDELINE_FIELDS), name: z.string(), value: z.string(), detail: z.string(), quote: z.string() })) });
export type GuidelineItems = z.infer<typeof Items>;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase(), has = (quote: string, x: string) => new RegExp(x.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'iu').test(quote);

/** Reads a brand guideline into Brand Book edits. Every value has to be in the passage it quotes, and that passage has to be in the file. */
export async function readGuidelines(cfg: LlmConfig, text: string, brand: BrandBook, signal?: AbortSignal): Promise<GuidelineProposal> {
  const out = await ask(cfg, { system: `You read a brand guideline and list the rules in it that fit these fields. A brand admin checks each one.
Fields:
- palette: name = color name, value = 6-digit hex.
- prohibited: value = the word or phrase never to use, name = the reason if the guideline gives one, detail = the replacement if it gives one.
- preferred: name = the word to avoid, value = the word to use instead.
- voice_description: value = the sentences that describe tone of voice, copied exactly.
- voice_max_exclamations, voice_max_sentence_words: value = a number.
- voice_avoid_all_caps: value = "true" or "false".
- font_heading, font_body: value = the font family name.
- disclaimer: name = a short key, value = the legal text, copied exactly.
How to answer:
- quote: the exact passage the rule comes from, copied character for character. The value must appear in it. Anything not in the guideline is thrown away.
- Leave unused parts "". Never fill a gap with your own knowledge of the brand.
${SOURCE_RULE}`, before: fence('guideline', text), request: { task: 'guidelines' }, schema: GUIDELINE_SCHEMA, shape: Items, signal, meta: { text } });
  const discarded: GuidelineProposal['discarded'] = [], items: GuidelineItem[] = [], data = structuredClone(brand); let unchanged = 0;
  if (out.items.length > MAX_ITEMS) discarded.push({ field: 'all', value: '', why: `Only the first ${MAX_ITEMS} rules were read.` });
  for (const i of out.items.slice(0, MAX_ITEMS)) {
    const value = i.value.replace(/\s+/g, ' ').trim(), name = i.name.replace(/\s+/g, ' ').trim(), detail = i.detail.replace(/\s+/g, ' ').trim(), no = (why: string) => void discarded.push({ field: i.field, value: value.slice(0, 120), why }), quote = locate(text, i.quote.slice(0, 2000));
    if (!quote) { no('Its quote is not in the guideline.'); continue; }
    if (!value) { no('It has no value.'); continue; }
    const add = (label: string, before: string, after: string, apply: GuidelineItem['apply']) => void items.push({ id: `g${items.length + 1}`, field: i.field, label, before, after, quote, apply }), missing = () => no('The value is not in the passage it quotes.');
    switch (i.field) {
      case 'palette': {
        const hex = /^#?([0-9a-f]{6})$/i.exec(value)?.[1]?.toUpperCase(); if (!hex) { no('It is not a 6-digit hex color.'); break; }
        if (!new RegExp(hex, 'i').test(quote)) { missing(); break; }
        if (data.palette.some((c) => same(c.hex, `#${hex}`))) { unchanged++; break; }
        const entry = { name: name && has(quote, name) ? name.slice(0, 60) : `#${hex}`, hex: `#${hex}` }; data.palette.push(entry); add('Color', '', `${entry.name} ${entry.hex}`, { path: 'palette', action: 'add', value: entry }); break;
      }
      case 'prohibited': {
        if (value.length > 100 || !has(quote, value)) { missing(); break; }
        if (data.prohibited.some((x) => same(x.term, value))) { unchanged++; break; }
        const entry = { term: value, reason: name && has(quote, name) ? name.slice(0, 200) : 'Listed in the brand guideline.', ...(detail && has(quote, detail) ? { suggestion: detail.slice(0, 100) } : {}) }; data.prohibited.push(entry); add('Prohibited term', '', `${value}${entry.suggestion ? `, use "${entry.suggestion}"` : ''}`, { path: 'prohibited', action: 'add', value: entry }); break;
      }
      case 'preferred': {
        if (!name || name.length > 100 || value.length > 100 || !has(quote, value) || !has(quote, name)) { missing(); break; }
        const old = data.voice.preferred.find((x) => same(x.avoid, name)); if (old && same(old.use, value)) { unchanged++; break; }
        if (old) { no(`The Brand Book already says to use "${old.use}" instead of "${old.avoid}".`); break; }
        const entry = { avoid: name, use: value }; data.voice.preferred.push(entry); add('Preferred word', '', `"${value}" not "${name}"`, { path: 'voice.preferred', action: 'add', value: entry }); break;
      }
      case 'voice_description': {
        const words = locate(text, i.value)?.replace(/\s+/g, ' '); if (!words || words.length > 1000) { missing(); break; }
        if (items.some((x) => x.field === i.field)) { no('Another passage was already used for the voice description.'); break; }
        if (same(data.voice.description, words)) { unchanged++; break; }
        add('Voice', data.voice.description, words, { path: 'voice.description', action: 'set', value: words }); data.voice.description = words; break;
      }
      case 'voice_max_exclamations': case 'voice_max_sentence_words': {
        const n = Number(value), key = i.field === 'voice_max_exclamations' ? 'maxExclamations' : 'maxSentenceWords', none = n === 0 && /\b(?:no|never|avoid|don['’]t)\b/i.test(quote);
        if (!Number.isInteger(n) || n < (key === 'maxExclamations' ? 0 : 5) || n > 100) { no('It is not a usable number.'); break; }
        if (!none && !new RegExp(`(?<!\\d)${n}(?!\\d)`).test(quote)) { missing(); break; }
        if (data.voice[key] === n) { unchanged++; break; }
        add(key === 'maxExclamations' ? 'Exclamation marks allowed' : 'Longest sentence, in words', String(data.voice[key]), String(n), { path: `voice.${key}`, action: 'set', value: n }); data.voice[key] = n; break;
      }
      case 'voice_avoid_all_caps': {
        const v = value.toLowerCase() === 'true'; if (!/\b(?:caps|capitals?|uppercase|upper case)\b/i.test(quote)) { missing(); break; }
        if (data.voice.avoidAllCaps === v) { unchanged++; break; }
        add('Avoid words in all capitals', data.voice.avoidAllCaps ? 'Yes' : 'No', v ? 'Yes' : 'No', { path: 'voice.avoidAllCaps', action: 'set', value: v }); data.voice.avoidAllCaps = v; break;
      }
      case 'font_heading': case 'font_body': {
        // The value ends up in a style rule, so only plain family names pass.
        const key = i.field === 'font_heading' ? 'heading' : 'body'; if (!/^[\p{L}\d][\p{L}\d -]{1,60}$/u.test(value) || !has(quote, value)) { missing(); break; }
        const old = data.fonts[key], first = old.split(',')[0]!.replace(/["']/g, ''); if (same(first, value)) { unchanged++; break; }
        const next = `${/\s|\d/.test(value) ? `"${value}"` : value}, ${old}`; add(key === 'heading' ? 'Heading font' : 'Body font', old, next, { path: `fonts.${key}`, action: 'set', value: next }); data.fonts[key] = next; break;
      }
      case 'disclaimer': {
        const words = locate(text, i.value)?.replace(/\s+/g, ' '); if (!words || words.length < 10 || words.length > 2000 || !has(quote, words)) { missing(); break; }
        if (data.disclaimers.some((x) => same(x.text, words))) { unchanged++; break; }
        const key = (name || 'disclaimer').toLowerCase().slice(0, 60); if (data.disclaimers.some((x) => same(x.key, key))) { no(`The Brand Book already has a "${key}" disclaimer with different wording. A person must choose.`); break; }
        // Making it mandatory would block every email without it, so that stays the admin's decision.
        const entry = { key, text: words, required: false }; data.disclaimers.push(entry); add('Disclaimer', '', words, { path: 'disclaimers', action: 'add', value: entry }); break;
      }
    }
  }
  return { items, data, unchanged, discarded, writer: writerOf(cfg) };
}
