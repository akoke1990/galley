import type { RichBlock, Run } from '@galley/ast';
const hex = (c: string) => { const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(c); return m ? `#${m.slice(1).map((x) => Number(x).toString(16).padStart(2, '0')).join('').toUpperCase()}` : /^#[0-9a-f]{6}$/i.test(c) ? c.toUpperCase() : undefined; };
/** Puts source content, merge tags included, into an editable node. `styles` carries over the email's own look. */
export function fill(root: HTMLElement, blocks: RichBlock[], styles: string[] = []): void {
  const d = root.ownerDocument, runs = (to: HTMLElement, list: Run[]) => { for (const r of list) {
    let n: Node = d.createTextNode(r.text); const wrap = (tag: string, f?: (e: HTMLElement) => void) => { const e = d.createElement(tag); f?.(e); e.append(n); n = e; };
    if (r.color) wrap('span', (e) => { e.style.color = r.color!; }); if (r.underline) wrap('u'); if (r.italic) wrap('em'); if (r.bold) wrap('strong');
    if (r.link) wrap('a', (e) => { e.setAttribute('href', r.link!.url); e.dataset.link = JSON.stringify(r.link); });
    to.append(n);
  } };
  root.replaceChildren(...blocks.map((b, i) => {
    const e = d.createElement(b.type === 'heading' ? `h${b.level}` : b.type === 'list' ? (b.ordered ? 'ol' : 'ul') : 'p'); if (styles[i]) e.setAttribute('style', styles[i]);
    if (b.type === 'list') for (const it of b.items) { const li = d.createElement('li'); runs(li, it); e.append(li); } else runs(e, b.runs);
    return e;
  }));
}
/** Reads edited markup back into the document's own shape. Anything else, such as pasted styling, is dropped. */
export function read(root: HTMLElement): RichBlock[] {
  const runs = (n: Node, f: Omit<Run, 'text'> = {}): Run[] => [...n.childNodes].flatMap((c): Run[] => {
    if (c.nodeType === 3) return c.textContent ? [{ text: c.textContent.replace(/\u00a0/g, ' ').replace(/\s*\n\s*/g, ' '), ...f }] : [];
    if (c.nodeType !== 1) return [];
    const e = c as HTMLElement, t = e.tagName; if (t === 'BR') return [{ text: '\n', ...f }];
    const g = { ...f }; if (t === 'B' || t === 'STRONG') g.bold = true; if (t === 'I' || t === 'EM') g.italic = true; if (t === 'U') g.underline = true;
    const color = (t === 'SPAN' || t === 'FONT') && (hex(e.style.color) ?? hex(e.getAttribute('color') ?? '')); if (color) g.color = color;
    if (t === 'A') { const saved = e.dataset.link ? (JSON.parse(e.dataset.link) as NonNullable<Run['link']>) : undefined, url = e.getAttribute('href') ?? ''; g.link = saved && saved.url === url ? saved : { url }; }
    return runs(e, g);
  });
  const tidy = (list: Run[]) => { const out: Run[] = []; for (const r of list) { const p = out.at(-1), { text, ...f } = r; if (p) { const { text: _t, ...pf } = p; if (JSON.stringify(pf) === JSON.stringify(f)) { p.text += text; continue; } } out.push({ ...r }); } if (out.length) { out[0]!.text = out[0]!.text.replace(/^\s+/, ''); const l = out.at(-1)!; l.text = l.text.replace(/\s+$/, ''); } return out.filter((r) => r.text); };
  const out: RichBlock[] = [], loose: Node[] = []; const flush = () => { if (!loose.length) return; const s = root.ownerDocument.createElement('span'); s.append(...loose.splice(0).map((n) => n.cloneNode(true))); const r = tidy(runs(s)); if (r.length) out.push({ type: 'paragraph', runs: r }); };
  const visit = (nodes: Iterable<Node>) => { for (const n of nodes) {
    const e = n as HTMLElement, t = n.nodeType === 1 ? e.tagName : ''; const h = /^H([1-6])$/.exec(t);
    if (h) { flush(); const r = tidy(runs(e)); if (r.length) out.push({ type: 'heading', level: Math.min(3, Number(h[1])) as 1 | 2 | 3, runs: r }); }
    else if (t === 'UL' || t === 'OL') { flush(); const items = [...e.children].map((li) => tidy(runs(li))).filter((i) => i.length); if (items.length) out.push({ type: 'list', ordered: t === 'OL', items }); }
    else if (t === 'P' || t === 'DIV') { flush(); if ([...e.children].some((c) => /^(P|DIV|UL|OL|H[1-6])$/.test(c.tagName))) { visit([...e.childNodes]); flush(); } else { const r = tidy(runs(e)); if (r.length) out.push({ type: 'paragraph', runs: r }); } }
    else loose.push(n);
  } };
  visit([...root.childNodes]); flush();
  return out.length ? out : [{ type: 'paragraph', runs: [{ text: '' }] }];
}
