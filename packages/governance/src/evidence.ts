import type { BrandBook, Doc, LibraryConfig } from '@galley/ast';
import { QA_RULES, type QaReport } from './qa.js';

/** One automated check as an approval record tells it. `findings` is empty when it ran and found nothing. */
export interface CheckRun { rule: string; looksFor: string; wcag: string | null; /** Whether a finding stops the release. */ blocks: boolean; findings: { message: string; where: string | null; versions: string[] }[] }
export interface CheckScope { channel: Doc['channel']; brand: Pick<BrandBook, 'disclaimers'>; library: Pick<LibraryConfig, 'qa' | 'settings' | 'tracking'>; /** Each version with its annotations still on. */ html: string[] }

type When = (x: CheckScope) => boolean;
const always: When = () => true, email: When = (x) => x.channel === 'email', signature: When = (x) => x.channel === 'signature', message: When = (x) => !signature(x);
const sized: When = (x) => { const all = x.html.flatMap((h) => h.match(/<img\b[^>]*>/gi) ?? []); return all.length > 0 && all.every((i) => /\sdata-g-bytes="\d+"/.test(i)); };

/**
 * What each rule looks for, in words no wider than the rule itself, and when it runs at all. A rule without an entry is left out of
 * the record unless it found something, because silence there would read as "checked and fine".
 */
export const RULE_SAYS: Record<string, readonly [looksFor: string, when: When]> = {
  'contrast': ['Text stands out from the plain color behind it', always],
  'alt-missing': ['Images have alternative text or are marked decorative', always],
  'alt-filename': ['Alternative text isn’t a file name', always],
  'image-dimensions': ['Images state their width and height', always],
  'image-weight': ['Images are under 1 MB', sized],
  'link-vague': ['Link text isn’t vague, such as “click here”', always],
  'link-empty': ['Links have text', always],
  'link-invalid': ['Links are complete and use https. Whether they open isn’t part of this', always],
  'tracking-missing': ['Links carry the tracking tags the library requires', (x) => message(x) && x.library.tracking.enabled && x.library.tracking.params.some((p) => p.required)],
  'lang-missing': ['The document states its language', message],
  'title-missing': ['The document has a title', message],
  'layout-table-role': ['Layout tables are marked as layout', always],
  'data-table-headers': ['Data tables have headers and a caption', always],
  'fake-list': ['Lists are real lists, not typed bullets', always],
  'heading-order': ['Headings don’t skip a level', always],
  'form-label': ['Form fields have labels', always],
  'duplicate-id': ['No id is used twice', always],
  'subject-missing': ['There is a subject line', (x) => email(x) && x.library.settings.subject.enabled],
  'preheader-missing': ['There is a preheader', (x) => email(x) && x.library.settings.preheader.enabled],
  'placeholder-text': ['No placeholder text is left', always],
  'guardrail': ['The content follows the Brand Book and each module’s rules', always],
  'disclaimer-missing': ['Disclaimers the Brand Book requires are there, word for word', (x) => message(x) && x.brand.disclaimers.some((d) => d.required)],
  'voice': ['The wording follows the brand voice settings', always],
  'module-removed': ['Every module is still in the library', always],
  'module-outdated': ['Modules are the latest version', always],
  'gmail-clip': ['The HTML is under Gmail’s size limit', email],
  'spam-trigger': ['None of the phrases on Galley’s spam list appear', email],
  'unsubscribe-missing': ['There is an unsubscribe link', email],
  'signature-size': ['The signature is under Gmail’s size limit', signature],
  'signature-person': ['The signature shows the person’s name', signature],
  'signature-reply-legal': ['Replies and forwards keep any legal text the signature has', signature],
};

/** The checks that looked at this work, with what each one found. */
export function checksThatRan(report: QaReport, x: CheckScope): CheckRun[] {
  return Object.entries(QA_RULES).flatMap(([rule, r]) => {
    const says = RULE_SAYS[rule], set = x.library.qa[rule], found = report.issues.filter((i) => i.rule === rule);
    if (!found.length && (set === 'off' || !says?.[1](x))) return [];
    return [{ rule, looksFor: says?.[0] ?? r.title, wcag: r.wcag ?? null, blocks: (set ?? r.severity) === 'block', findings: found.map((i) => ({ message: i.message, where: i.location ?? null, versions: [...i.variants] })) }];
  });
}
