/**
 * Adds someone's signature to a finished message. This is for mail that Gmail's settings and the Outlook add-in never see,
 * such as mail written in the app a phone came with.
 *
 * Three rules keep real mail safe:
 * 1. A message is bytes. The only changes are insertions at known places, so attachments, other parts and old text
 *    encodings come out exactly as they went in. (A text is packed anew only when its own encoding can't hold the signature.)
 * 2. When anything is unclear, the message goes on untouched, and the reason is reported.
 * 3. The signature goes under what the person wrote and above the thread they answer, and never where one already is.
 *
 * Inside this file a "byte string" is a string with one character per byte (latin1). In one, `\s` and `trim()` are off limits:
 * they count 0xA0 as a space, which is the second half of an "à" in UTF-8.
 */
export interface MimeSignature { html: string; text: string; marker?: string }
export interface StampMimeResult<T = string> { mime: T; stamped: boolean; reason?: string }
export interface StampOptions {
  /** Changing a message breaks a DKIM signature it already has, and receivers may then call it forged. Set this only when the next mail server signs again. */
  resigned?: boolean;
}

/** One header with its folds undone, and where it stands in the message. */
interface Field { name: string; value: string; at: number; end: number }
interface Part { fields: Field[]; headEnd: number; body: number; end: number; type: string; params: Map<string, string>; encoding: string; file: boolean; parts: Part[] }
interface Edit { at: number; end: number; put: string }

class Leave extends Error { constructor(readonly reason: string) { super(reason); } }
const leave = (reason: string): never => { throw new Leave(reason); };

const MARKER = 'data-galley-sig', DONE = 'X-Galley-Signature';
const utf8 = (s: string) => Buffer.from(s, 'utf8').toString('latin1');
/** Without `ignoreBOM`: with it, Node 22 drops a "ÿ" at the start of a text in windows-1252. */
const decoded = (bytes: string, charset: string, fatal = false) => new TextDecoder(charset, { fatal }).decode(Buffer.from(bytes, 'latin1'));

// ---------- The message ----------

function head(s: string, from: number, end: number): Pick<Part, 'fields' | 'headEnd' | 'body'> | null {
  const fields: Field[] = [];
  for (let i = from; i < end;) {
    const nl = s.indexOf('\n', i), stop = nl < 0 || nl >= end ? end : nl, next = Math.min(stop + 1, end), line = s.slice(i, stop).replace(/\r$/, ''), last = fields.at(-1);
    if (!line) return { fields, headEnd: i, body: next };
    if (/^[ \t]/.test(line)) { if (!last) return null; last.value += ` ${line.replace(/^[ \t]+/, '')}`; last.end = next; }
    else { const colon = line.indexOf(':'); if (colon < 1) return null; fields.push({ name: line.slice(0, colon).replace(/[ \t]+$/, '').toLowerCase(), value: line.slice(colon + 1).replace(/^[ \t]+/, ''), at: i, end: next }); }
    i = stop + 1;
  }
  return fields.length ? { fields, headEnd: end, body: end } : null; // nothing follows, as in an empty file
}
const field = (p: Pick<Part, 'fields'>, name: string) => { const all = p.fields.filter((f) => f.name === name); return all.length > 1 ? leave('malformed') : all[0]; };

/** Where each part starts and ends. The line break before a boundary belongs to the boundary. */
function split(s: string, body: number, end: number, boundary: string): [number, number][] {
  const mark = `--${boundary}`, out: [number, number][] = []; let from = -1;
  for (let i = s.startsWith(mark, body) ? body : s.indexOf(`\n${mark}`, body) + 1; i > 0 && i < end; i = s.indexOf(`\n${mark}`, i) + 1) {
    const nl = s.indexOf('\n', i), stop = nl < 0 || nl >= end ? end : nl, rest = s.slice(i + mark.length, stop).replace(/[ \t\r]+$/, '');
    if (rest && rest !== '--') continue; // another boundary that starts with the same characters
    if (from >= 0) out.push([from, Math.max(from, s[i - 2] === '\r' ? i - 2 : i - 1)]);
    if (rest) return out.length && out.length <= 500 ? out : leave('malformed_multipart');
    from = Math.min(stop + 1, end);
  }
  return leave('malformed_multipart'); // it never closes, so it was cut short on the way
}

function read(s: string, at: number, end: number, depth = 0): Part {
  const found = head(s, at, end), h = found && (depth || found.body > found.headEnd) ? found : leave(depth ? 'malformed_multipart' : 'invalid_mime'), ct = field(h, 'content-type')?.value ?? '', params = new Map<string, string>();
  for (const m of ct.matchAll(/;[ \t]*([^ \t=;"]+)[ \t]*=[ \t]*(?:"((?:\\.|[^"\\])*)"|([^ \t;]*))/g)) if (!params.has(m[1]!.toLowerCase())) params.set(m[1]!.toLowerCase(), m[2]?.replace(/\\(.)/g, '$1') ?? m[3] ?? '');
  const type = /^[^ \t;]+/.exec(ct)?.[0].toLowerCase() ?? 'text/plain', disposition = field(h, 'content-disposition')?.value ?? '', parts: Part[] = [];
  if (type.startsWith('multipart/')) { if (depth > 8) leave('malformed_multipart'); for (const [a, b] of split(s, h.body, end, params.get('boundary') || leave('missing_boundary'))) parts.push(read(s, a, b, depth + 1)); }
  return { ...h, end, type, params, parts, encoding: (field(h, 'content-transfer-encoding')?.value ?? '7bit').replace(/[ \t;].*$/, '').toLowerCase(), file: /^attachment\b|;[ \t]*filename\*?[\d*]*[ \t]*=/i.test(disposition) || params.has('name') || params.has('name*') };
}
const every = (p: Part): Part[] => [p, ...p.parts.flatMap(every)];

/** The parts that show what the person wrote: one text, or the same text in more than one format. */
function written(s: string, p: Part): Part[] {
  if (/^(?:multipart\/(?:signed|encrypted)|application\/(?:x-)?pkcs7-mime)$/.test(p.type)) leave('signed_or_encrypted');
  if (!p.parts.length) return !p.file && /^text\/(?:plain|html)$/.test(p.type) ? [p] : [];
  if (p.type === 'multipart/alternative') return p.parts.flatMap((x) => written(s, x));
  if (p.type === 'multipart/related') return written(s, p.parts[0]!);
  const shown = p.parts.map((x) => written(s, x)).filter((x) => x.length), first = shown[0] ?? [];
  // Apple Mail cuts one text in two around a file that stands between its lines. The signature belongs to the second half, unless the thread starts in the first.
  const halves = first.length === 1 ? shown.filter((x) => x.length === 1 && x[0]!.type === first[0]!.type).flat() : [];
  return halves.length > 1 ? [halves.find((x) => place(x, unpack(s, x), MARKER).above) ?? halves.at(-1)!] : first;
}

// ---------- Encodings ----------

const ESCAPE = /=(?:[ \t]*\r?\n|([0-9A-Fa-f]{2}))/g;
function unpack(s: string, p: Part): string {
  const raw = s.slice(p.body, p.end);
  if (/^(?:7bit|8bit|binary)$/.test(p.encoding)) return raw;
  if (p.encoding === 'quoted-printable') return raw.replace(ESCAPE, (_, hex?: string) => (hex ? String.fromCharCode(parseInt(hex, 16)) : ''));
  if (p.encoding !== 'base64') return leave('unsupported_encoding');
  const packed = raw.replace(/[ \t\r\n]/g, ''); return packed.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(packed) ? leave('malformed') : Buffer.from(packed, 'base64').toString('latin1');
}
/** Where the n-th byte of a quoted-printable text stands in its packed form. */
function packedAt(raw: string, n: number): number {
  let from = 0, done = 0;
  for (const m of raw.matchAll(ESCAPE)) {
    const plain = m.index - from; if (n < done + plain) break;
    done += plain; if (m[1] && n === done) return m.index;
    if (m[1]) done++; from = m.index + m[0].length;
  }
  return from + n - done;
}
function quoted(bytes: string, eol: string): string {
  return bytes.split(eol).map((line) => {
    let out = '', width = 0;
    for (let i = 0; i < line.length; i++) {
      const c = line.charCodeAt(i), plain = (c > 32 && c < 127 && c !== 61) || ((c === 32 || c === 9) && i < line.length - 1), x = plain ? line[i]! : `=${c.toString(16).toUpperCase().padStart(2, '0')}`;
      if (width + x.length > 75) { out += `=${eol}`; width = 0; }
      out += x; width += x.length;
    }
    return out;
  }).join(eol);
}
/** An empty part has no blank line after its headers yet. */
const gap = (p: Part, eol: string) => (p.body === p.headEnd ? eol : '');
/** Packs a whole text anew. What it says stays the same, plus the addition. */
function repack(s: string, p: Part, bytes: string, eol: string, toUtf8 = false): Edit[] {
  const raw = s.slice(p.body, p.end), out: Edit[] = [];
  const header = (name: string, change: (now: string | null) => string) => { const f = p.fields.find((x) => x.name === name); out.push({ at: f?.at ?? p.headEnd, end: f?.end ?? p.headEnd, put: change(f ? s.slice(f.at, f.end) : null) }); };
  if (p.encoding === 'base64') {
    const width = raw.replace(/^[\r\n]+/, '').split(/\r?\n/)[0]!.length, packed = Buffer.from(bytes, 'latin1').toString('base64'), tail = /[ \t\r\n]*$/.exec(raw)!.index;
    out.push({ at: p.body, end: p.body + tail, put: gap(p, eol) + (packed.match(new RegExp(`.{1,${width >= 4 && width <= 76 ? width - (width % 4) : 76}}`, 'g'))?.join(eol) ?? '') });
  } else {
    out.push({ at: p.body, end: p.end, put: gap(p, eol) + quoted(bytes, eol) });
    if (p.encoding !== 'quoted-printable') header('content-transfer-encoding', () => `Content-Transfer-Encoding: quoted-printable${eol}`);
  }
  if (toUtf8) header('content-type', (now) => { if (!now) return `Content-Type: text/plain; charset=utf-8${eol}`; const named = now.replace(/(;[ \t\r\n]*charset[ \t]*=[ \t]*)(?:"[^"]*"|[^ \t\r\n;]*)/i, '$1utf-8'); return p.params.has('charset') ? named : now.replace(/[ \t\r\n;]*$/, `; charset=utf-8${eol}`); });
  return out;
}
/** Puts bytes into a text at `at` without touching the rest of it, if its encoding allows that. */
function insert(s: string, p: Part, bytes: string, at: number, add: string, eol: string): Edit[] {
  if (p.encoding === 'quoted-printable') { const i = p.body + packedAt(s.slice(p.body, p.end), at); return [{ at: i, end: i, put: gap(p, eol) + quoted(add, eol) }]; }
  const fits = (p.encoding !== '7bit' || !/[\x80-\xff]/.test(add) || /[\x80-\xff]/.test(bytes)) && add.split(eol).every((x) => x.length < 990); // mail servers cut lines after 998
  return p.encoding !== 'base64' && fits ? [{ at: p.body + at, end: p.body + at, put: gap(p, eol) + add }] : repack(s, p, bytes.slice(0, at) + add + bytes.slice(at), eol);
}

// ---------- Where it goes ----------

/** `own` is what the person wrote themselves, without the thread below it. `above` says that the place found is on top of a thread. */
interface Place { at: number; above: boolean; own: string; marked: boolean }

/** How mail apps mark the thread below a reply. The second kind has nothing around it: everything after it is the old message. */
const WRAPPED = /\b(?:class\s*=\s*["']?[^"'>]*\b(?:gmail_quote|moz-cite-prefix|yahoo_quoted|protonmail_quote|ms-outlook-mobile-reference-message)\b|type\s*=\s*["']?cite\b)/i;
const BARE = /\bid\s*=\s*["']?(?:x_)*(?:appendonsend|divRplyFwdMsg|mail-editor-reference-message-container)\b|\bborder-top:\s*solid #(?:E1E1E1|B5C4DF)\b/i;
const DASHES = /^[ \t]*-{4,} ?[^-\r\n]{4,60}? ?-{4,}[ \t]*$/;
const BLOCK = /^(?:address|article|blockquote|body|br|center|d[dlt]|div|h[1-6r]|html|li|ol|p|pre|section|table|tbody|t[dhr]|tfoot|thead|ul)$/;
/** "On Tue, Dec 1, 2026 at 10:04, Dana wrote:" in any language: it has a date, a time or an address, and ends with a colon. */
const leads = (x: string) => x.length < 400 && /:[ \t\r\n\xa0]*$/.test(x) && /@|\b(?:19|20)\d\d\b|\d[:.]\d\d/.test(x);

const NAMED = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['szlig', 'ß'], ['aelig', 'æ'], ['AElig', 'Æ'], ['oslash', 'ø'], ['Oslash', 'Ø']]);
const plainText = (x: string) => x.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,10}));?/gi, (_, d?: string, h?: string, n?: string) => { const c = d ? Number(d) : h ? parseInt(h, 16) : -1; return c >= 0 ? (c <= 0x10ffff ? String.fromCodePoint(c) : '') : NAMED.get(n!) ?? /^([a-z])(?:acute|grave|circ|uml|cedil|tilde|ring|caron)$/i.exec(n!)?.[1] ?? ' '; });
const says = (x: string) => /[A-Za-z0-9\x80-\u{10ffff}]/u.test(plainText(x).replace(/\xc2?\xa0|\xe2\x80[\x80-\x8f\xaf]|\xef\xbb\xbf|[\u200b-\u200f\ufeff]/g, ''));

/** Reads tags and words in one pass, in time that grows with the length and nothing else: the thread below may come from a stranger. */
function scan(html: string, on: { text: (x: string) => void; tag: (name: string, closes: boolean, at: number, end: number, raw: string) => boolean | void }) {
  let low = '';
  for (let i = 0; i < html.length;) {
    const lt = html.indexOf('<', i); on.text(html.slice(i, lt < 0 ? html.length : lt)); if (lt < 0) return;
    if (html.startsWith('<!--', lt)) { const e = html.indexOf('-->', lt + 4); if (e < 0) return; i = e + 3; continue; }
    const m = /^<(\/?)([a-z][a-z0-9]*)/i.exec(html.slice(lt, lt + 24)); if (!m && html[lt + 1] !== '!') { on.text('<'); i = lt + 1; continue; }
    let end = 0, open = ''; for (let k = lt + 1, stop = Math.min(html.length, lt + 4000); k < stop; k++) { const c = html[k]!; if (open) { if (c === open) open = ''; } else if (c === '"' || c === "'") open = c; else if (c === '>') { end = k + 1; break; } }
    end ||= html.indexOf('>', lt) + 1; if (!end) return;
    const name = m?.[2]!.toLowerCase() ?? '!'; if (on.tag(name, !!m?.[1], lt, end, html.slice(lt, Math.min(end, lt + 2000)))) return;
    if (!m?.[1] && /^(?:style|script|title|textarea)$/.test(name)) { low ||= html.toLowerCase(); const e = low.indexOf(`</${name}`, end); if (e < 0) return; end = e; }
    i = end;
  }
}

function placeInHtml(html: string, marker: string): Place {
  const fresh = (at: number) => ({ at, text: '' });
  let line = fresh(0), last = fresh(0), lines = 0, rule = -1, at = -1, own = '', marked = false, bare = false, body = -1, tail = -1, quote: { name: string; depth: number } | null = null;
  const next = (from: number) => { if (says(line.text)) { last = line; lines++; rule = -1; } own += `${line.text}\n`; line = fresh(from); };
  /** A thread starts. Its place counts only if nothing the person wrote follows it, so with answers between the lines the last one wins. */
  const start = (from: number) => { next(from); const lead = leads(plainText(last.text)); if (at < 0 || lines > (lead ? 1 : 0)) at = lead ? last.at : rule >= 0 ? rule : from; lines = 0; last = fresh(from); };
  scan(html, {
    text: (x) => { if (!quote) line.text += x; },
    tag: (name, closes, from, to, raw) => {
      if (quote) { if (name === quote.name && !raw.endsWith('/>')) quote.depth += closes ? -1 : 1; if (!quote.depth) { quote = null; line = fresh(to); } return; }
      if (closes && name === 'body') body = from; else if (closes && name === 'html') tail = from;
      if (raw.includes(marker)) marked = true;
      if (!closes && BARE.test(raw)) { start(from); return (bare = true); }
      if (!closes && WRAPPED.test(raw)) { start(from); quote = { name, depth: 1 }; return; }
      if (!BLOCK.test(name)) return;
      if (DASHES.test(plainText(line.text).replace(/[\r\n]+/g, ''))) { const old = line.at; line = fresh(old); start(old); return (bare = true); }
      next(closes || name === 'br' || name === 'hr' ? to : from); if (name === 'hr') rule = from;
    },
  });
  if (!bare) next(html.length);
  const above = at >= 0 && (bare || !lines);
  return { at: above ? at : body >= 0 ? body : tail >= 0 ? tail : html.length, above, own, marked };
}

function placeInText(text: string): Place {
  const lines: { at: number; x: string }[] = []; for (let i = 0; i >= 0 && i <= text.length;) { const nl = text.indexOf('\n', i); lines.push({ at: i, x: text.slice(i, nl < 0 ? text.length : nl).replace(/\r$/, '') }); i = nl < 0 ? -1 : nl + 1; }
  const blank = (x: string) => /^[ \t]*$/.test(x), after = (i: number) => lines.slice(i + 1, i + 4).find((l) => !blank(l.x))?.x ?? '';
  // Outlook and Samsung draw a line and then repeat the headers of the old message.
  const cut = lines.findIndex((l, i) => (DASHES.test(l.x) || /^_{20,}[ \t]*$/.test(l.x)) && /^[^:]{2,20}:[ \t].*(?:@|\d)/.test(after(i))), stop = cut < 0 ? lines.length : cut;
  let i = stop - 1; while (i >= 0 && (blank(lines[i]!.x) || lines[i]!.x.startsWith('>'))) i--;
  const first = lines.slice(i + 1, stop).findIndex((l) => l.x.startsWith('>')), own = lines.slice(0, stop).filter((l) => !l.x.startsWith('>')).map((l) => l.x).join('\n');
  if (first < 0 && cut < 0) return { at: i < 0 ? 0 : lines[i]!.at + lines[i]!.x.replace(/[ \t]+$/, '').length, above: false, own, marked: false };
  let at = first < 0 ? stop : i + 1 + first;
  // The line that introduces the quote may have been wrapped by the mail app.
  if (first >= 0) for (let k = i, said = ''; k >= 0 && k > i - 3 && !blank(lines[k]!.x); k--) { said = `${lines[k]!.x} ${said}`; if (leads(said)) { at = k; break; } }
  return { at: lines[at]!.at, above: true, own, marked: false };
}
const place = (p: Part, bytes: string, marker: string) => (p.type === 'text/html' ? placeInHtml(bytes, marker) : placeInText(bytes));

// ---------- The signature ----------

const folded = (x: string) => x.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
function linesOf(sig: MimeSignature): string[] {
  let html = ''; scan(sig.html, { text: (x) => { html += x; }, tag: (name) => { if (BLOCK.test(name)) html += '\n'; } });
  return [...new Set((sig.html ? plainText(html) : sig.text).split('\n').map((x) => folded(x.replace(/https?:\/\/[^ ]+/g, ''))).filter((x) => x.length > 3))];
}
/** Gmail or Outlook may already have added it, perhaps an older version. Most of its lines are proof enough, and a typed name is not. */
function carries(own: string, sig: MimeSignature): boolean { const lines = linesOf(sig), has = folded(own); return lines.length > 0 && lines.filter((x) => has.includes(x)).length >= lines.length * 0.6; }

/** Letters outside ASCII become numbered references, which read the same in every charset. Long lines break between two attributes, where a line break means nothing. */
function portable(html: string, eol: string): string {
  const ascii = html.replace(/\P{ASCII}/gu, (c) => `&#${c.codePointAt(0)};`).replace(/\r?\n/g, '\n');
  return ascii.split('\n').flatMap((line) => { const out: string[] = []; while (line.length > 900) { const cut = [...line.slice(0, 900).matchAll(/ (?=[a-z-]+=")/g)].at(-1)?.index; if (!cut) break; out.push(line.slice(0, cut)); line = line.slice(cut + 1); } return [...out, line]; }).join(eol);
}

function sign(s: string, p: Part, sig: MimeSignature, marker: string, eol: string, asText: boolean): Edit[] {
  const bytes = unpack(s, p), charset = (p.params.get('charset') || 'us-ascii').toLowerCase();
  // In these, a plain letter isn't one plain byte.
  if (/^(?:utf-?(?:7|16|32)|ucs-?[24]|iso-10646|iso-2022|hz-|x?-?ebcdic|ibm|cp?0?37)/.test(charset)) leave('unsupported_charset');
  if (p.params.has('charset*')) leave('unclear_charset');
  if (/^-----BEGIN PGP (?:SIGNED )?MESSAGE-----/m.test(bytes)) leave('signed_or_encrypted');
  const { at, above, own, marked } = place(p, bytes, marker); let readable = own; try { readable = decoded(own, charset); } catch { /* an unknown charset: compare the bytes */ }
  if (marked || carries(p.type === 'text/html' ? plainText(readable) : readable, sig)) leave('already_stamped');
  if (p.type === 'text/html') {
    const html = sig.html || sig.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\r?\n/g, '<br>'), block = html.includes(marker) ? html : `<div ${marker}="1">${html}</div>`;
    return insert(s, p, bytes, at, `${eol}<br>${portable(block, eol)}${above ? '<br>' : ''}${eol}`, eol);
  }
  const flowed = p.params.get('format')?.toLowerCase() === 'flowed', lines = sig.text.replace(/[ \t\r\n]+$/, '').split(/\r?\n/).map((x) => x.replace(/[ \t]+$/, '')).map((x) => (flowed && /^(?: |>|From )/.test(x) ? ` ${x}` : x)).join(eol);
  // Mail apps cut everything below "-- " when someone replies, so it can't stand above the thread.
  const add = above ? `${lines}${eol}${eol}` : `${eol}${eol}${lines.startsWith('--') ? '' : `-- ${eol}`}${lines}${at === bytes.length ? eol : ''}`;
  if (/^utf-?8$/.test(charset) || !/\P{ASCII}/u.test(add)) return insert(s, p, bytes, at, utf8(add), eol);
  // This charset may lack letters the signature has. UTF-8 has them all, so the text moves there, if it can be read without a doubt.
  if (/[\x80-\xff]/.test(bytes) && (/^(?:us-)?ascii$/.test(charset) || (asText && /^(?:7bit|8bit|binary)$/.test(p.encoding)))) leave('unclear_charset');
  try { return repack(s, p, utf8(decoded(bytes.slice(0, at), charset, true) + add + decoded(bytes.slice(at), charset, true)), eol, true); } catch (e) { if (e instanceof Leave) throw e; return leave('unclear_charset'); }
}

function plan(s: string, sig: MimeSignature, opts: StampOptions, asText: boolean): Edit[] {
  const root = read(s, 0, s.length), eol = /\r?\n/.exec(s)![0], has = (n: string) => root.fields.find((f) => f.name === n), marker = /^[a-z][a-z0-9-]*$/i.test(sig.marker ?? '') ? sig.marker! : MARKER;
  const targets = written(s, root);
  if (has(DONE.toLowerCase())) leave('already_stamped');
  // An out-of-office reply, a delivery report or an invitation isn't a letter someone wrote.
  if (/^auto-/i.test(has('auto-submitted')?.value ?? '') || root.type === 'multipart/report') leave('automatic');
  const parts = every(root); if (parts.some((p) => p.type === 'text/calendar' && !p.file && p.params.has('method'))) leave('calendar');
  // Outlook would show its own copy of the text, which sits in a format of its own, and not the one signed here.
  if (parts.some((p) => p.type === 'application/ms-tnef')) leave('outlook_rich_text');
  if (!targets.length) leave('no_stampable_part');
  const edits = targets.flatMap((p) => sign(s, p, sig, marker, eol, asText));
  if (has('dkim-signature') && !opts.resigned) leave('dkim_signed');
  const packed = edits.some((e) => /^content-/i.test(e.put)) && !has('mime-version') ? `MIME-Version: 1.0${eol}` : '';
  return [...edits, { at: root.headEnd, end: root.headEnd, put: `${packed}${DONE}: added${eol}` }];
}

/** Signs a message, or says why it was left alone. Every version of the text gets the signature, or none does. */
export const stampMimeMessage = (raw: Buffer, sig: MimeSignature, opts: StampOptions = {}): StampMimeResult<Buffer> => stamp(raw, sig, opts, false);
function stamp(raw: Buffer, sig: MimeSignature, opts: StampOptions, asText: boolean): StampMimeResult<Buffer> {
  try {
    const s = raw.toString('latin1'), out: string[] = []; let from = 0;
    for (const e of plan(s, sig, opts, asText).sort((a, b) => a.at - b.at)) { out.push(s.slice(from, e.at), e.put); from = e.end; }
    return { mime: Buffer.from(out.join('') + s.slice(from), 'latin1'), stamped: true };
  } catch (e) { if (e instanceof Leave) return { mime: raw, stamped: false, reason: e.reason }; throw e; }
}
/** The same for a message held as text, which can only be a message in UTF-8. */
export function stampMimeSignature(rawMime: string, sig: MimeSignature, opts: StampOptions = {}): StampMimeResult {
  const r = stamp(Buffer.from(rawMime, 'utf8'), sig, opts, true); return { ...r, mime: r.stamped ? r.mime.toString('utf8') : rawMime };
}

/** Who a message is from, and whether it answers another one. */
export function describeMail(raw: Buffer | string): { from?: string; reply: boolean } {
  const s = typeof raw === 'string' ? raw : raw.toString('latin1', 0, 262_144), fields = head(s, 0, s.length)?.fields ?? [], from = fields.filter((f) => f.name === 'from');
  const value = from.length === 1 ? from[0]!.value : '', address = /<([^<>\s@]+@[^<>\s@]+)>[^<>]*$/.exec(value)?.[1] ?? /([^\s<>,;"'()]+@[^\s<>,;"'()]+)/.exec(value)?.[1];
  return { ...(address ? { from: address.toLowerCase() } : {}), reply: fields.some((f) => (f.name === 'in-reply-to' || f.name === 'references') && !!f.value) };
}
