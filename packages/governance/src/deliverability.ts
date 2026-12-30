import { Resolver } from 'node:dns/promises';
import * as cheerio from 'cheerio';

// ---------- Links and pictures ----------

/** One request that does not follow redirects, for headers only. It throws an error with a `code` when there was no answer. Whoever supplies it decides which addresses may be reached. */
export type OpenLink = (url: string, init: { method: 'HEAD' | 'GET'; signal: AbortSignal }) => Promise<{ status: number; location?: string | undefined; type?: string | undefined; /** Read from Galley's own storage. */ stored?: boolean }>;
/** `not_checked` means nothing was learned about the link. It is neither good nor bad news. */
export type LinkState = 'works' | 'broken' | 'not_checked';
export interface LinkResult {
  url: string; kind: 'link' | 'image'; state: LinkState; /** In plain words. Empty when there is nothing to add. */ why: string; status: number | null;
  /** Where it ended up, or where Galley stopped following it. */ finalUrl: string; redirectCount: number; missingTracking: string[]; domainAllowed: boolean;
}
/** `works`, `broken` and `notChecked` add up to `total`. */
export interface LinkSummary { total: number; works: number; broken: number; notChecked: number; redirected: number; missingTracking: number; disallowedDomains: number }
export interface LinkReport { results: LinkResult[]; summary: LinkSummary; checkedAt: string }

const MAX_REDIRECTS = 10, AT_ONCE = 8;
/** The site answered, but not in a way that says whether the page opens for people. Many sites answer automated visitors like this. */
const TURNED_AWAY = new Set([401, 402, 403, 407, 408, 425, 429, 451, 503, 999]);
const NO_ANSWER: Record<string, [LinkState, string]> = {
  ENOTFOUND: ['broken', 'There is no site at this address.'],
  ERR_INVALID_URL: ['broken', 'It isn’t a complete web address.'],
  CERT_HAS_EXPIRED: ['broken', 'Its security certificate has expired, so browsers will warn people.'],
  ERR_TLS_CERT_ALTNAME_INVALID: ['broken', 'Its security certificate belongs to another site, so browsers will warn people.'],
  NOT_HTTPS: ['not_checked', 'It isn’t an ordinary https address, so Galley didn’t open it.'],
  BLOCKED: ['not_checked', 'This address isn’t public, so Galley didn’t open it. People outside your network can’t either.'],
  UNREADABLE: ['not_checked', 'Galley couldn’t read this picture from its own storage. Try again.'],
};

/** Why an address can't be opened from here at all, or null if it can. */
function setApart(url: string, system: boolean): [LinkState, string] | null {
  if (!url) return ['broken', 'There is no address here.'];
  if (system || /\{\{|%%|\$\{|\{%|<%/.test(url) || url.startsWith('https://preview.galley.invalid/')) return ['not_checked', 'Your email platform fills this in when it sends.'];
  if (/^(?:mailto|tel|sms):/i.test(url)) return ['not_checked', 'It opens an email or phone app.'];
  if (url.startsWith('#')) return ['not_checked', 'It points to a place on the same page.'];
  if (/^(?:data|cid):/i.test(url)) return ['not_checked', 'The picture is part of the email itself.'];
  return URL.canParse(url) ? null : NO_ANSWER.ERR_INVALID_URL!;
}
function judge(status: number, kind: LinkResult['kind'], type?: string): [LinkState, string] {
  if (status >= 200 && status < 300) return kind === 'image' && type && !/^(?:image\/|(?:application|binary)\/octet-stream)/i.test(type) ? ['broken', `It opened, but it isn’t a picture (${type.split(';')[0]}).`] : ['works', ''];
  if (status === 404 || status === 410) return ['broken', `The site says there is nothing here (${status}).`];
  if (TURNED_AWAY.has(status)) return ['not_checked', `The site turned Galley away (${status}). It may still open for people, so try it yourself.`];
  return status >= 400 ? ['broken', `The site answered with an error (${status}).`] : ['not_checked', `Galley doesn’t know what the site’s answer means (${status}).`];
}
async function probe(url: string, kind: LinkResult['kind'], open: OpenLink, timeoutMs: number): Promise<Pick<LinkResult, 'state' | 'why' | 'status' | 'finalUrl' | 'redirectCount'>> {
  let at = url, hops = 0, status: number | null = null, method: 'HEAD' | 'GET' = 'HEAD'; const signal = AbortSignal.timeout(timeoutMs);
  const end = ([state, why]: [LinkState, string]) => ({ state, why: hops && why ? `It redirects. ${why}` : why, status, finalUrl: at, redirectCount: hops });
  try {
    for (;;) {
      const r = await open(at, { method, signal }); status = r.status;
      if (r.status >= 300 && r.status < 400 && r.location) {
        if (hops === MAX_REDIRECTS) return end(['not_checked', `It did so more than ${MAX_REDIRECTS} times, so Galley stopped following it.`]);
        hops++; status = null; at = new URL(r.location, at).toString(); continue;
      }
      // Some sites refuse the short form of a request, so nothing is called broken until it was asked for in full.
      if (r.status >= 400 && method === 'HEAD') { method = 'GET'; continue; }
      return end(r.stored ? ['works', 'Stored in Galley, and the file is there.'] : judge(r.status, kind, r.type));
    }
  } catch (e) {
    status = null;
    return end(signal.aborted ? ['not_checked', `It didn’t answer within ${Math.max(1, Math.round(timeoutMs / 1000))} seconds. Try it yourself.`] : NO_ANSWER[(e as { code?: string }).code ?? ''] ?? ['not_checked', 'Galley couldn’t connect to it. Try again, or open it yourself.']);
  }
}

/** Opens every link and picture in a rendered page once. Each one is accounted for, including those that can't be opened from here. */
export async function checkLinks(html: string, o: { open: OpenLink; timeoutMs?: number; requiredTracking?: string[]; allowedDomains?: string[] }): Promise<LinkReport> {
  const $ = cheerio.load(html), targets = new Map<string, { url: string; kind: LinkResult['kind']; system: boolean; tracked: boolean }>();
  const add = (raw: string | undefined, kind: LinkResult['kind'], system = false, tracked = false) => { if (raw === undefined) return; const url = raw.trim(), k = `${kind}|${url}`, have = targets.get(k); if (have) have.tracked ||= tracked; else targets.set(k, { url, kind, system, tracked }); };
  $('a[href]').each((_, n) => add(n.attribs.href, 'link', n.attribs['data-g-system'] === '1', n.attribs['data-g-untracked'] !== '1'));
  $('img[src]').each((_, n) => add(n.attribs.src, 'image'));
  $('[background]').each((_, n) => add(n.attribs.background, 'image'));
  $('[style*="background-image"]').each((_, n) => add(/background-image:\s*url\((["']?)(.*?)\1\)/i.exec(n.attribs.style ?? '')?.[2], 'image'));

  const list = [...targets.values()], results = new Array<LinkResult>(list.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, async () => {
    while (next < list.length) {
      const i = next++, { url, kind, system, tracked } = list[i]!, apart = setApart(url, system), u = apart ? null : new URL(url);
      const rules = u && kind === 'link' ? { missingTracking: tracked ? (o.requiredTracking ?? []).filter((k) => !u.searchParams.get(k)) : [], domainAllowed: !o.allowedDomains || o.allowedDomains.some((d) => u.hostname === d.toLowerCase() || u.hostname.endsWith(`.${d.toLowerCase()}`)) } : { missingTracking: [], domainAllowed: true };
      results[i] = { url, kind, ...(apart ? { state: apart[0], why: apart[1], status: null, finalUrl: url, redirectCount: 0 } : await probe(url, kind, o.open, o.timeoutMs ?? 6000)), ...rules };
    }
  }));
  const count = (f: (r: LinkResult) => boolean) => results.filter(f).length;
  return { results, summary: { total: results.length, works: count((r) => r.state === 'works'), broken: count((r) => r.state === 'broken'), notChecked: count((r) => r.state === 'not_checked'), redirected: count((r) => r.redirectCount > 0), missingTracking: count((r) => r.missingTracking.length > 0), disallowedDomains: count((r) => !r.domainAllowed) }, checkedAt: new Date().toISOString() };
}

// ---------- Records mailbox providers read to see who sent an email ----------

/** `none` means DNS answered that there is nothing there. `not_looked_up` means it didn't answer, which says nothing about the record. */
export type RecordState = 'found' | 'none' | 'not_looked_up';
export interface SenderRecord { state: RecordState; /** Where Galley looked. */ host: string; record?: string; /** What the record itself shows to be wrong. */ problems: string[]; /** Worth knowing, including what Galley did not look at. */ notes: string[] }
export interface SenderReport {
  domain: string; checkedAt: string; spf: SenderRecord; dmarc: SenderRecord & { policy?: 'reject' | 'quarantine' | 'none' }; bimi: SenderRecord;
  dkim: Omit<SenderRecord, 'host' | 'record'> & { selectors: { selector: string; state: RecordState; problem?: string }[] };
}
/** Names providers often use. There is no way to ask a domain for its real ones. */
const COMMON_SELECTORS = ['default', 'google', 'selector1', 'selector2', 'k1', 's1', 's2', 'mail', 'dkim'];
const FAILED = 'Galley couldn’t look this up. The DNS server didn’t answer, so try again.';

function tagsOf(record: string): Map<string, string> {
  return new Map(record.split(';').flatMap((part) => { const i = part.indexOf('='); return i > 0 ? [[part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim()] as const] : []; }));
}
function spf(host: string, found: string[]): SenderRecord {
  const all = found.filter((r) => /^v=spf1(?:\s|$)/i.test(r)), record = all[0], problems: string[] = [], notes: string[] = [];
  if (!record) return { state: 'none', host, problems, notes: ['That can be fine. SPF is read at the domain bounces go to, and many email platforms use their own.'] };
  if (all.length > 1) problems.push(`There are ${all.length} SPF records. Only one is allowed, so mailbox providers may ignore them all.`);
  const terms = record.toLowerCase().split(/\s+/).slice(1), bare = terms.map((x) => x.replace(/^[+\-~?]/, '')), to = terms.find((x) => x.startsWith('redirect='))?.slice(9);
  const lookups = bare.filter((x) => /^(?:include:|exists:|redirect=|(?:a|mx|ptr)(?:$|[:/]))/.test(x)).length, last = terms.find((x) => /^[+\-~?]?all$/.test(x));
  if (lookups > 10) problems.push(`It needs ${lookups} lookups, more than 10, so mailbox providers will treat it as an error.`);
  else if (lookups) notes.push('Galley didn’t follow the records it points to, so it can’t say whether they stay within the limit of 10 lookups.');
  if (last === 'all' || last === '+all') problems.push('It ends in “+all”, which lets any server send as this domain.');
  else if (last === '?all') problems.push('It ends in “?all”, which says nothing about servers that aren’t listed.');
  else if (!last && to) notes.push(`It hands over to ${to}, which Galley didn’t read.`);
  else if (!last) problems.push('It doesn’t say what to do with servers that aren’t listed. It should end in “-all” or “~all”.');
  if (bare.some((x) => /^ptr(?:$|:)/.test(x))) problems.push('It uses “ptr”, which is no longer recommended.');
  return { state: 'found', host, record, problems, notes };
}
function dmarc(domain: string, host: string, found: string[]): SenderReport['dmarc'] {
  const all = found.filter((r) => /^v=DMARC1(?:\s*;|$)/i.test(r)), record = all[0], problems: string[] = [];
  if (!record) return { state: 'none', host, problems, notes: domain.split('.').length > 2 ? ['A parent domain’s policy may still apply. Check that domain too.'] : [] };
  if (all.length > 1) problems.push(`There are ${all.length} DMARC records. Only one is allowed, so mailbox providers will ignore them all.`);
  const tags = tagsOf(record), p = tags.get('p')?.toLowerCase(), policy = p === 'reject' || p === 'quarantine' || p === 'none' ? p : undefined, pct = tags.get('pct');
  if (!policy) problems.push('It has no valid policy. It needs “p=none”, “p=quarantine” or “p=reject”.');
  else if (policy === 'none') problems.push('Its policy is “none”, which only asks for reports and doesn’t stop anyone faking this domain.');
  if (pct !== undefined && pct !== '100') problems.push(/^\d{1,2}$/.test(pct) ? `It applies to only ${pct}% of mail.` : `“pct=${pct}” isn’t a valid share of mail.`);
  return { state: 'found', host, record, ...(policy ? { policy } : {}), problems, notes: /mailto:/i.test(tags.get('rua') ?? '') ? [] : ['It doesn’t name an address for reports, so nobody hears about failing mail.'] };
}
function bimi(host: string, found: string[], policy: SenderReport['dmarc']): SenderRecord {
  const record = found.find((r) => /^v=BIMI1(?:\s*;|$)/i.test(r)), problems: string[] = []; if (!record) return { state: 'none', host, problems, notes: [] };
  const tags = tagsOf(record), logo = tags.get('l'), notes = logo ? ['Galley didn’t open the logo or its certificate.'] : [];
  if (logo === '') return { state: 'found', host, record, problems, notes: ['It asks mailbox providers not to show a logo for this domain.'] };
  if (!logo) problems.push('It doesn’t name a logo.'); else if (!/^https:\/\//i.test(logo)) problems.push('Its logo must be at an https address.');
  if (policy.state === 'found' && (policy.policy === undefined || policy.policy === 'none' || policy.problems.some((x) => x.includes('%')))) problems.push('Logos are shown only when DMARC is set to quarantine or reject all failing mail.');
  if (policy.state === 'none') problems.push('Logos are shown only for domains with a DMARC policy.');
  return { state: 'found', host, record, problems, notes };
}

/** Reads a domain's public SPF, DKIM, DMARC and BIMI records. It sends nothing, so it can't say whether mail is delivered. */
export async function checkSenderDomain(raw: string, o: { resolveTxt?: ((host: string) => Promise<string[][]>) | undefined; dkimSelectors?: string[] } = {}): Promise<SenderReport> {
  const domain = raw.trim().toLowerCase().replace(/\.+$/, ''), dns = new Resolver({ timeout: 4000, tries: 2 }), named = !!o.dkimSelectors?.length, selectors = named ? o.dkimSelectors! : COMMON_SELECTORS;
  /** The TXT records at a name, or null when DNS gave no answer. */
  const read = async (host: string): Promise<string[] | null> => {
    try { return (await (o.resolveTxt ?? ((h) => dns.resolveTxt(h)))(host)).map((x) => x.join('').trim()).filter(Boolean); } catch (e) { return ['ENOTFOUND', 'ENODATA'].includes((e as { code?: string }).code ?? '') ? [] : null; }
  };
  const at = { spf: domain, dmarc: `_dmarc.${domain}`, bimi: `default._bimi.${domain}` }, unread = (host: string): SenderRecord => ({ state: 'not_looked_up', host, problems: [], notes: [FAILED] });
  const [s, d, b, ...keys] = await Promise.all([read(at.spf), read(at.dmarc), read(at.bimi), ...selectors.map((x) => read(`${x}._domainkey.${domain}`))]);
  const policy = d ? dmarc(domain, at.dmarc, d) : unread(at.dmarc);
  const tried = selectors.map((selector, i): SenderReport['dkim']['selectors'][number] => {
    const found = keys[i], record = found?.find((r) => /(?:^|;\s*)(?:v=DKIM1|p=)/i.test(r)); if (!found) return { selector, state: 'not_looked_up' }; if (!record) return { selector, state: 'none' };
    const key = tagsOf(record).get('p') ?? ''; return { selector, state: 'found', ...(!key ? { problem: `“${selector}” has an empty key, which means it was withdrawn.` } : /^[A-Za-z0-9+/=\s]+$/.test(key) ? {} : { problem: `The key at “${selector}” isn’t valid.` }) };
  });
  const state = tried.some((x) => x.state === 'found') ? 'found' : tried.some((x) => x.state === 'not_looked_up') ? 'not_looked_up' : 'none', notes: string[] = [];
  if (state === 'found') notes.push('This shows which keys are published. It doesn’t show that your mail is signed with them.');
  else if (state === 'none') notes.push(named ? 'Check the names with your email platform.' : 'Galley tried common names, and yours may be different. Ask your email platform for the DKIM selector and add it above.');
  if (tried.some((x) => x.state === 'not_looked_up')) notes.push(`Galley couldn’t look up ${tried.filter((x) => x.state === 'not_looked_up').map((x) => x.selector).join(', ')}. Try again.`);
  // One working key is enough, so a withdrawn one is a problem only when nothing else was found.
  const works = tried.some((x) => x.state === 'found' && !x.problem);
  return { domain, checkedAt: new Date().toISOString(), spf: s ? spf(at.spf, s) : unread(at.spf), dmarc: policy, dkim: { state, selectors: tried, problems: works ? [] : tried.flatMap((x) => x.problem ?? []), notes }, bimi: b ? bimi(at.bimi, b, policy) : unread(at.bimi) };
}

// ---------- Inbox preview metadata ----------

export interface ClientInboxPreview {
  key: 'gmail_desktop' | 'apple_mail_ios' | 'outlook_desktop' | 'outlook_mobile';
  client: string;
  senderName: string;
  subject: string;
  subjectTruncated: boolean;
  subjectLimit: number;
  preheader: string;
  preheaderTruncated: boolean;
  preheaderLimit: number;
}

export interface InboxPreviewMeta {
  senderName: string;
  subject: {
    text: string;
    length: number;
    words: number;
    hasEmoji: boolean;
    emojis: string[];
  };
  preheader: {
    text: string;
    length: number;
    words: number;
    hasEmoji: boolean;
    emojis: string[];
  };
  hasEmoji: boolean;
  emojis: string[];
  /** How the cut-off points below were reached. */ basis: string;
  clients: ClientInboxPreview[];
  tips: string[];
}

const EMOJI_RE = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu;
const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });

function graphemes(s: string): string[] {
  return [...GRAPHEME_SEGMENTER.segment(s)].map((seg) => seg.segment);
}

function truncateGraphemes(s: string, limit: number): { text: string; truncated: boolean } {
  const chars = graphemes(s);
  if (limit <= 0) return { text: '', truncated: chars.length > 0 };
  if (chars.length <= limit) return { text: s, truncated: false };
  return { text: `${chars.slice(0, Math.max(1, limit - 1)).join('').trimEnd()}…`, truncated: true };
}

function countWords(s: string): number {
  const trimmed = s.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function inboxPreviewMeta(subject: string, preheader: string, senderName = 'Your Brand'): InboxPreviewMeta {
  const cleanSubject = subject.trim();
  const cleanPreheader = preheader.trim();
  const subjectLen = graphemes(cleanSubject).length;
  const preheaderLen = graphemes(cleanPreheader).length;
  const subjectEmojis = cleanSubject.match(EMOJI_RE) ?? [];
  const preheaderEmojis = cleanPreheader.match(EMOJI_RE) ?? [];
  const allEmojis = [...subjectEmojis, ...preheaderEmojis];

  // Typical lengths, not measured ones. Gmail on a computer shares one line of about 120 characters between the subject and preheader.
  const gmailSubjectLimit = 70;
  const gmailPreheaderLimit = Math.max(0, 120 - Math.min(subjectLen, gmailSubjectLimit));

  const specs: {
    key: ClientInboxPreview['key'];
    client: string;
    subjectLimit: number;
    preheaderLimit: number;
  }[] = [
    { key: 'gmail_desktop', client: 'Gmail Desktop', subjectLimit: gmailSubjectLimit, preheaderLimit: gmailPreheaderLimit },
    { key: 'apple_mail_ios', client: 'Apple Mail iOS', subjectLimit: 41, preheaderLimit: 90 },
    { key: 'outlook_desktop', client: 'Outlook Desktop', subjectLimit: 55, preheaderLimit: 50 },
    { key: 'outlook_mobile', client: 'Outlook Mobile', subjectLimit: 40, preheaderLimit: 45 },
  ];

  const clients: ClientInboxPreview[] = specs.map((spec) => {
    const sub = truncateGraphemes(cleanSubject, spec.subjectLimit);
    const pre = truncateGraphemes(cleanPreheader, spec.preheaderLimit);
    return {
      key: spec.key,
      client: spec.client,
      senderName,
      subject: sub.text,
      subjectTruncated: sub.truncated,
      subjectLimit: spec.subjectLimit,
      preheader: pre.text,
      preheaderTruncated: pre.truncated,
      preheaderLimit: spec.preheaderLimit,
    };
  });

  const tips: string[] = [];
  if (!cleanSubject) {
    tips.push('Add a clear, specific subject line before sending.');
  } else {
    if (subjectLen > 60) {
      tips.push(`The subject is ${subjectLen} characters, so most inboxes are likely to cut it short. Aim for 35 to 50.`);
    } else if (subjectLen > 41) {
      tips.push(`The subject is ${subjectLen} characters, so phones are likely to cut it short. Put the key words first.`);
    }
    if (subjectLen >= 8 && cleanSubject === cleanSubject.toUpperCase() && /[A-Z]/.test(cleanSubject)) {
      tips.push('Avoid a subject in all capitals. It is harder to read.');
    }
    if (/[!?]{2,}/.test(cleanSubject)) {
      tips.push('Avoid repeated exclamation or question marks in the subject line.');
    }
    if (subjectEmojis.length > 2) {
      tips.push(`The subject has ${subjectEmojis.length} emojis. They look different from one inbox to another, so use one at most.`);
    }
  }

  if (!cleanPreheader) {
    tips.push('Add a preheader of 35 to 90 characters. Without one, many inboxes show the first words of the email instead.');
  } else {
    if (preheaderLen < 30) {
      tips.push(`The preheader is short (${preheaderLen} characters), so some inboxes may add words from the email. Aim for 35 to 90.`);
    } else if (preheaderLen > 90) {
      tips.push(`The preheader is ${preheaderLen} characters, so most inboxes are likely to cut it short. Aim for 35 to 90.`);
    }
    if (cleanSubject && cleanPreheader.toLowerCase().startsWith(cleanSubject.toLowerCase())) {
      tips.push('The preheader repeats the subject. Use it to add something new.');
    }
  }

  return {
    senderName,
    subject: {
      text: cleanSubject,
      length: subjectLen,
      words: countWords(cleanSubject),
      hasEmoji: subjectEmojis.length > 0,
      emojis: subjectEmojis,
    },
    preheader: {
      text: cleanPreheader,
      length: preheaderLen,
      words: countWords(cleanPreheader),
      hasEmoji: preheaderEmojis.length > 0,
      emojis: preheaderEmojis,
    },
    hasEmoji: allEmojis.length > 0,
    emojis: allEmojis,
    basis: 'These are estimates from typical lengths. Where an inbox cuts the text depends on the app, the size of its window and its font.',
    clients,
    tips,
  };
}
