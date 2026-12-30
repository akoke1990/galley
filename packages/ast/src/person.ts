import type { Doc, ModuleInstance } from './schema.js';

/** Details a signature can show about one person, and nothing more. Pay, birthdays, home addresses and ID numbers have no place here on purpose. */
export const PERSON_FIELDS = {
  name: 'Name', pronouns: 'Pronouns', title: 'Job title', department: 'Department', email: 'Email address', phone: 'Phone', mobile: 'Mobile',
  office: 'Office', address: 'Office address', booking: 'Booking link', linkedin: 'LinkedIn page', photo: 'Photo',
  credentials: 'Credentials', license: 'License ID', calendarLabel: 'Booking label', website: 'Website', twitter: 'X / Twitter', github: 'GitHub',
} as const;
export type PersonField = keyof typeof PERSON_FIELDS;
export type PersonFacts = Partial<Record<PersonField, string>>;
/** `country` picks the legal text. It is the country of the person's office, never of their home. `eventBadge` holds the key of an admin-approved event badge the person opted into. */
export interface SignaturePerson extends PersonFacts { country?: string; eventBadge?: string }

/** {{person.title}}. Global, so use it with matchAll or replace only. */
export const PERSON_TAG = /\{\{\s*person\.([a-zA-Z]+)\s*\}\}/g;
/** Links that come whole from a person's own details. They are checked again for each person. */
export const PERSON_URL = /^\{\{person\.(booking|linkedin|website|twitter|github)\}\}$/;
export const PERSON_PHOTO = '{{person.photo}}';
export const isPersonField = (k: string): k is PersonField => Object.hasOwn(PERSON_FIELDS, k);

/** Every detail a design asks for, in reading order. */
export function personFieldsIn(doc: Doc): PersonField[] {
  const found = new Set<PersonField>();
  const source = doc.signatureMeta?.compactModules ? JSON.stringify([doc.modules, doc.signatureMeta.compactModules]) : JSON.stringify(doc.modules);
  for (const m of source.matchAll(PERSON_TAG)) if (isPersonField(m[1]!)) found.add(m[1]);
  return (Object.keys(PERSON_FIELDS) as PersonField[]).filter((k) => found.has(k));
}

/** Whether one person sees this part on this day. Days are whole and inclusive: a banner that ends on the 31st still shows on the 31st. */
export function showsFor(m: ModuleInstance, doc: Doc, who: { country?: string | undefined }, day: string): boolean {
  const w = m.when;
  if (!w) return true;
  if ((w.from && day < w.from) || (w.to && day > w.to)) return false;
  if (w.countries?.length) return !!who.country && w.countries.includes(who.country);
  // "Everyone else": no other copy of the same part names this country. People without a known country get this one too.
  if (w.others) return !who.country || !doc.modules.some((x) => x.id !== m.id && x.key === m.key && x.when?.countries?.includes(who.country!));
  return true;
}

/** A part that carries legal text: it sits in the footer, says so in its name, or depends on the office country. */
export const isLegalPart = (m: Pick<ModuleInstance, 'role' | 'key' | 'name' | 'when'>): boolean => m.role === 'footer' || /disclaimer|legal|confidential|disclosure/i.test(`${m.key} ${m.name}`) || !!m.when?.countries?.length || !!m.when?.others;
/** A part that advertises something. A first or last day alone does not make it one, because a notice can have dates too. */
export const isBannerPart = (m: ModuleInstance, doc: Pick<Doc, 'signatureMeta'>): boolean => !isLegalPart(m) && (m.key === doc.signatureMeta?.bannerCampaignKey || /banner|campaign|promo/i.test(`${m.key} ${m.name}`));
