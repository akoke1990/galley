import { CompileError } from './dialects.js';

/** A section of an email is far smaller than this. Anything past it is a whole website, or an attempt to tie up the server. */
export const IMPORT_LIMITS = { chars: 500_000, nodes: 20_000, depth: 100 } as const;

/** `used` marks what made it into the module, so whatever is left can be named. */
export interface ElNode { kind: 'element'; tag: string; attrs: Record<string, string>; children: Node[]; used?: boolean }
export interface TextNode { kind: 'text'; text: string; used?: boolean }
export type Node = ElNode | TextNode;

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
  'mj-image', 'mj-divider', 'mj-spacer', 'mj-font', 'mj-breakpoint',
]);
/** Tags people often leave open. Opening one ends the one before it, as it does in a browser. */
const ENDS: Record<string, readonly string[]> = { li: ['li'], p: ['p'], td: ['td', 'th'], th: ['td', 'th'], tr: ['td', 'th', 'tr'] };
/** Their contents are code, not markup, and are never imported. */
const CODE: Record<string, { end: RegExp; note: string }> = {
  script: { end: /<\/script(?=[\s/>])/gi, note: 'Left out a <script>. Modules can’t run code.' },
  style: { end: /<\/style(?=[\s/>])/gi, note: 'Left out a <style> block. Styles written on the tags themselves were kept.' },
};

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201D', ldquo: '\u201C' };
export function decodeEntities(s: string): string {
  return s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp|mdash|ndash|rsquo|lsquo|rdquo|ldquo));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()] ?? all;
    const code = hex ? Number.parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : all;
  });
}

const NAME = /[a-zA-Z][a-zA-Z0-9-]*(?::[a-zA-Z0-9-]+)*(?=[\s/>])/y, GAP = /[\s/]*/y, KEY = /[^\s/>][^\s/>=]*/y, IS = /\s*=\s*/y, BARE = /[^\s>]*/y;

/**
 * Reads HTML or MJML into a tree in one pass. Every step moves forward, and a search that finds nothing ends the
 * reading, so the time it takes grows with the length of the markup and with nothing else.
 */
export function readMarkup(src: string, note: (what: string) => void): ElNode {
  if (src.length > IMPORT_LIMITS.chars) throw new CompileError(`This is ${src.length.toLocaleString('en-US')} characters; the limit is ${IMPORT_LIMITS.chars.toLocaleString('en-US')}. Paste one section at a time.`);
  const root: ElNode = { kind: 'element', tag: '#root', attrs: {}, children: [] }, stack: ElNode[] = [root];
  let at = 0, from = 0, nodes = 0, cut = false;
  const add = (n: Node) => {
    if (++nodes > IMPORT_LIMITS.nodes) throw new CompileError('This is too much HTML for one module. Paste one section at a time.');
    stack.at(-1)!.children.push(n);
  };
  const text = (to: number) => { if (to > from) add({ kind: 'text', text: decodeEntities(src.slice(from, to)) }); };
  const eat = (re: RegExp): string | null => { re.lastIndex = at; const m = re.exec(src); if (m) at = re.lastIndex; return m && m[0]; };
  const unfinished = () => { if (!cut) note('The markup stops in the middle of a tag or a comment. Everything after that point was left out.'); cut = true; at = src.length; };
  /** Moves past the next `mark` and returns what came before it. Without one, the rest belongs to something unfinished. */
  const until = (mark: string): string => {
    const i = src.indexOf(mark, at), found = src.slice(at, i < 0 ? src.length : i);
    if (i < 0) unfinished(); else at = i + mark.length;
    return found;
  };

  while (at < src.length) {
    const lt = src.indexOf('<', at);
    if (lt < 0) break;
    const next = src[lt + 1];
    if (next === '!' || next === '?') {
      text(lt);
      const comment = src.startsWith('<!--', lt);
      at = lt + 2;
      const inside = until(comment ? '-->' : '>');
      if (comment && /^--\[if (?!!)/i.test(inside)) note('Left out code meant only for Outlook. Galley writes its own.');
      from = at;
      continue;
    }
    at = lt + (next === '/' ? 2 : 1);
    const name = eat(NAME)?.toLowerCase();
    if (!name) { at = lt + 1; continue; } // A lone "<", as in "< 5%"
    text(lt);

    if (next === '/') {
      until('>');
      from = at;
      for (let i = stack.length - 1; i >= 1; i--) if (stack[i]!.tag === name) { stack.length = i; break; }
      continue;
    }

    const attrs = Object.create(null) as Record<string, string>;
    let closed = false;
    while (at < src.length) {
      closed = eat(GAP)!.endsWith('/');
      if (at >= src.length || src[at] === '>') break;
      const key = eat(KEY)!.toLowerCase();
      let value = '';
      if (eat(IS) !== null) { const quote = src[at]; if (quote === '"' || quote === "'") { at++; value = until(quote); } else value = eat(BARE)!; }
      attrs[key] ??= decodeEntities(value);
    }
    if (at >= src.length) { unfinished(); from = at; break; }
    from = ++at;

    while (ENDS[name]?.includes(stack.at(-1)!.tag)) stack.pop();
    const code = CODE[name];
    if (code) {
      note(code.note);
      if (closed) continue;
      code.end.lastIndex = at;
      const end = code.end.exec(src);
      if (end) at = end.index; else unfinished();
      from = at;
      continue;
    }
    const el: ElNode = { kind: 'element', tag: name, attrs, children: [] };
    add(el);
    if (closed || VOID_TAGS.has(name)) continue;
    stack.push(el);
    if (stack.length > IMPORT_LIMITS.depth) throw new CompileError(`This HTML is nested more than ${IMPORT_LIMITS.depth} levels deep. Paste one section at a time.`);
  }
  text(src.length);
  return root;
}
