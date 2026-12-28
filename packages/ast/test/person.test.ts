import { expect, it } from 'vitest';
import { PERSON_FIELDS, isPersonField, personFieldsIn, showsFor, type Doc, type ModuleInstance } from '../src/index.js';

const mod = (id: number, when?: ModuleInstance['when'], text = ''): ModuleInstance => ({ id, key: 'legal', version: 1, rows: [{ text }], ...(when ? { when } : {}) }) as unknown as ModuleInstance;
const doc = (...modules: ModuleInstance[]) => ({ modules }) as unknown as Doc, today = '2026-06-15';

it('knows only work details', () => {
  for (const k of ['salary', 'birthday', 'homeAddress', 'ssn', 'constructor', '__proto__']) expect(isPersonField(k)).toBe(false);
  expect(Object.keys(PERSON_FIELDS)).toHaveLength(12);
});
it('lists the details a design asks for, once each and in reading order', () => { expect(personFieldsIn(doc(mod(1, undefined, '{{person.phone}} {{ person.name }}'), mod(2, undefined, '{{person.name}} {{person.salary}}')))).toEqual(['name', 'phone']); });
it('counts the first and last day in', () => {
  const m = mod(1, { from: '2026-03-01', to: '2026-03-31' }), on = (day: string) => showsFor(m, doc(m), {}, day);
  expect([on('2026-02-28'), on('2026-03-01'), on('2026-03-31'), on('2026-04-01')]).toEqual([false, true, true, false]);
});
it('gives everyone exactly one legal text, also without a country', () => {
  const de = mod(1, { countries: ['DE', 'AT'] }), rest = mod(2, { others: true }), d = doc(de, rest);
  for (const country of ['DE', 'AT', 'US', undefined]) expect([de, rest].filter((m) => showsFor(m, d, { country }, today))).toHaveLength(1);
});
