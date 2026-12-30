import { expect, it } from 'vitest';
import { PERSON_FIELDS, PERSON_URL, isPersonField, personFieldsIn, showsFor, type Doc, type ModuleInstance } from '../src/index.js';

const mod = (id: number, when?: ModuleInstance['when'], text = ''): ModuleInstance => ({ id, key: 'legal', version: 1, rows: [{ text }], ...(when ? { when } : {}) }) as unknown as ModuleInstance;
const doc = (...modules: ModuleInstance[]) => ({ modules }) as unknown as Doc, today = '2026-06-15';

it('knows only work details and keeps original 12 fields first', () => {
  for (const k of ['salary', 'birthday', 'homeAddress', 'ssn', 'constructor', '__proto__']) expect(isPersonField(k)).toBe(false);
  const keys = Object.keys(PERSON_FIELDS);
  expect(keys).toHaveLength(18);
  expect(keys.slice(0, 12)).toEqual(['name', 'pronouns', 'title', 'department', 'email', 'phone', 'mobile', 'office', 'address', 'booking', 'linkedin', 'photo']);
  expect(keys.slice(12)).toEqual(['credentials', 'license', 'calendarLabel', 'website', 'twitter', 'github']);
});
it('matches extended PERSON_URL fields only', () => {
  for (const ok of ['{{person.booking}}', '{{person.linkedin}}', '{{person.website}}', '{{person.twitter}}', '{{person.github}}']) {
    expect(PERSON_URL.test(ok)).toBe(true);
  }
  for (const bad of ['{{person.name}}', '{{person.email}}', '{{person.phone}}', '{{person.photo}}', 'https://example.com']) {
    expect(PERSON_URL.test(bad)).toBe(false);
  }
});
it('lists the details a design asks for, once each and in reading order (including camelCase and compactModules)', () => {
  expect(personFieldsIn(doc(mod(1, undefined, '{{person.phone}} {{ person.name }}'), mod(2, undefined, '{{person.name}} {{person.salary}} {{person.calendarLabel}}')))).toEqual(['name', 'phone', 'calendarLabel']);
  const withCompact = { modules: [mod(1, undefined, '{{person.name}}')], signatureMeta: { compactModules: [mod(2, undefined, '{{person.credentials}} {{person.github}}')] } } as unknown as Doc;
  expect(personFieldsIn(withCompact)).toEqual(['name', 'credentials', 'github']);
});
it('counts the first and last day in', () => {
  const m = mod(1, { from: '2026-03-01', to: '2026-03-31' }), on = (day: string) => showsFor(m, doc(m), {}, day);
  expect([on('2026-02-28'), on('2026-03-01'), on('2026-03-31'), on('2026-04-01')]).toEqual([false, true, true, false]);
});
it('gives everyone exactly one legal text, also without a country', () => {
  const de = mod(1, { countries: ['DE', 'AT'] }), rest = mod(2, { others: true }), d = doc(de, rest);
  for (const country of ['DE', 'AT', 'US', undefined]) expect([de, rest].filter((m) => showsFor(m, d, { country }, today))).toHaveLength(1);
});
