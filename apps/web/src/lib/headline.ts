import type { EmailBrief } from './types';
const COUNT = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
/** Says what is on this person's desk in words, most pressing first. Counts come from the lists on the page. */
export function headline(sign: EmailBrief[], release: EmailBrief[], drafts: EmailBrief[]): { title: string; more: string } {
  const n = (x: number, one: string, many: string) => `${COUNT[x] ?? x} ${x === 1 ? one : many}`, parts: { full: string; short: string }[] = [];
  if (sign.length) parts.push({ full: `${n(sign.length, 'proof is', 'proofs are')} waiting for your signature`, short: `${sign.length} to sign` });
  if (release.length) parts.push({ full: `${n(release.length, 'campaign is', 'campaigns are')} signed and ready to release`, short: `${release.length} ready to release` });
  if (drafts.length) parts.push({ full: `${n(drafts.length, 'draft is', 'drafts are')} in your hands`, short: `${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'} in progress` });
  const rest = parts.slice(1).map((p) => p.short); return { title: parts[0]?.full ?? 'Your desk is clear', more: rest.length ? `Also ${rest.join(' and ')}.` : parts.length ? '' : 'No proof needs you right now.' };
}
export const greeting = (h = new Date().getHours()) => (h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening');
