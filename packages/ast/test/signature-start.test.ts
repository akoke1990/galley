import { describe, expect, it } from 'vitest';
import { BrandBook, ModuleDef, PERSON_TAG, elementsOf, isPersonField, plainSignature } from '../src/index.js';

const book = (palette: string[], more: Partial<BrandBook> = {}) => BrandBook.parse({
  name: 'Any company', palette: palette.map((hex, i) => ({ name: `Color ${i + 1}`, hex })), fonts: { heading: 'Georgia, serif', body: 'Arial, sans-serif' }, spacing: [10, 20], logos: [], disclaimers: [], prohibited: [], allowedDomains: [],
  voice: { description: '', maxExclamations: 0, maxSentenceWords: 26, avoidAllCaps: true, preferred: [] }, variations: [], ...more,
});

describe('the plain signature a library can start from', () => {
  it('is a valid part for signatures only, and says nothing but the person’s own details', () => {
    const part = plainSignature('signature_details', book(['#FFFFFF', '#2B4ACB', '#1B1F3B']));
    expect(ModuleDef.parse(part)).toEqual(part);
    expect(part).toMatchObject({ key: 'signature_details', channels: ['signature'], version: 1 });
    const words = JSON.stringify(elementsOf(part)), tags = [...words.matchAll(PERSON_TAG)].map((m) => m[1]!);
    expect(new Set(tags)).toEqual(new Set(['name', 'title', 'phone', 'email'])); for (const x of tags) expect(isPersonField(x)).toBe(true);
    const copy = elementsOf(part).flatMap((e) => (e.type === 'text' ? e.content : [])).flatMap((b) => ('runs' in b ? b.runs.map((r) => r.text) : [])).join(' ').replace(/\{\{[^}]*\}\}/g, '');
    expect(copy).toMatch(/^[\s|]*$/);
  });
  it('takes its ink and spacing from the Brand Book', () => {
    const inks = (b: BrandBook) => elementsOf(plainSignature('k', b)).map((e) => ('style' in e ? (e.style as { color?: string }).color : undefined));
    expect(new Set(inks(book(['#FFFFFF', '#2B4ACB', '#1B1F3B'])))).toEqual(new Set(['#1B1F3B']));
    // Nothing on this palette can be read on white, so the text keeps Galley's own near-black.
    expect(new Set(inks(book(['#FFF3B0', '#FFD166'])))).toEqual(new Set([undefined]));
    expect(plainSignature('k', book(['#111111'])).style).toMatchObject({ paddingY: 0, paddingX: 0 });
  });
});
