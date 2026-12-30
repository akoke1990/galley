'use client';
import { useDroppable } from '@dnd-kit/core'; import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'; import { createPortal } from 'react-dom';
import type { RichBlock } from '@galley/ast'; import { assemble, calm, part, settle } from '@/lib/motion'; import { fill, read } from '@/lib/rich'; import { Icon, type IconName } from '../icons'; import { Button, IconButton } from '../kit';
/** The width to draw a page at. Under 600 px an email turns into its phone layout, so on a wide screen it is drawn at 640 and scaled down. */
export const usePageWidth = () => { const [w, set] = useState(640); useEffect(() => { const m = matchMedia('(max-width: 639px)'), on = () => set(m.matches ? 375 : 640); on(); m.addEventListener('change', on); return () => m.removeEventListener('change', on); }, []); return w; };
export interface Sel { moduleId: number; elementId?: number }
export interface Box { id: number; top: number; height: number }
export interface Mark { moduleId: number; elementId?: number; n: number | string; /** pencil: a note or a change. stop: needs a look. skip: a change left out. ink: a plain marker. wait: advice. */ tone: 'pencil' | 'stop' | 'skip' | 'ink' | 'wait'; label?: string; /** Rings the part itself. */ ring?: boolean; /** A bar down the left side of the part. */ edge?: boolean; /** Exact words to underline on the page. */ quote?: string }
/** What the page needs so that someone can type on it. Every change goes out at once, so nothing is lost when the page is drawn again. */
export interface PageText {
  /** The words to edit, or null when this text cannot be edited here. */ open: (s: Sel) => RichBlock[] | null;
  /** Hears every change. */ type: (s: Sel, words: RichBlock[]) => void;
  /** Typing there has ended. */ send: (s: Sel) => void;
  /** Words to show in place of the saved ones, because they are on their way or could not be saved. */ waiting: () => { at: Sel; words: RichBlock[] }[];
  saved: (s: Sel) => RichBlock[] | undefined; subscribe: (f: () => void) => () => void;
}
/** Typing starts where the double-click was, not at the first letter. */
const caret = (d: Document, cell: HTMLElement, e: MouseEvent) => {
  const p = d.caretPositionFromPoint?.(e.clientX, e.clientY), r = p ? d.createRange() : d.caretRangeFromPoint?.(e.clientX, e.clientY); if (!r) return; if (p) r.setStart(p.offsetNode, p.offset);
  const s = d.getSelection(); if (s && cell.contains(r.startContainer)) { r.collapse(true); s.removeAllRanges(); s.addRange(r); }
};
interface Props { html: string; width: number; dark?: boolean; selected?: Sel | null; onSelect?: (s: Sel | null) => void; marks?: Mark[]; dropping?: boolean; dropAfterHeader?: (id: number) => boolean; /** Actions for the chosen section. They stand beside the page. Without room there they get `tight`, and must fit in one small button on the page's edge. */ tools?: (b: Box, tight: boolean) => ReactNode; /** Lets text be typed on the page. */ text?: PageText; onLocked?: (s: Sel) => void; title: string; className?: string; /** Shrink to the space there is. Never grows. */ fit?: boolean;
  /** Where the text formatting goes while someone types on the page, so it covers nothing. Without it, it floats above the text. */ bench?: HTMLElement | null; /** A refused edit, marked in red where it was tried. */ flag?: Sel | null; /** Changes with every refusal, so its choices fan out again. */ resetKey?: number;
  /** Marks in the margin beside each section. */ margin?: (b: Box) => ReactNode; /** Keys pressed while the page has focus and no text is being edited. */ onKey?: (e: KeyboardEvent) => void; /** The page's document, each time one is drawn. */ onDoc?: (d: Document) => void; /** Choices to show at a refused edit. */ fix?: ReactNode; /** Sets the first drawing section by section, then calls back. */ onSet?: () => void; /** A note shown on the page under one part. */ callout?: { at: Sel; body: ReactNode }; /** Changes when the page was altered in place, so positions are read again. */ drawn?: string; /** Allowed Brand Book domains for quick-fill in the inline link popover. */ allowedDomains?: string[] }
/** Shows the compiler's real output. The frame runs no scripts; the parent only reads positions and hosts inline editing. */
export function Canvas({ html, width, dark, selected, onSelect, marks = [], dropping, dropAfterHeader, tools, text, onLocked, title, className = '', fit, bench, flag, resetKey, margin, onKey, onDoc, fix, onSet, callout, drawn, allowedDomains }: Props) {
  const frame = useRef<HTMLIFrameElement>(null), [height, setHeight] = useState(600), [boxes, setBoxes] = useState<Box[]>([]), [rects, setRects] = useState<Record<string, { top: number; left: number; width: number; height: number }>>({}), [editing, setEditing] = useState<{ top: number; left: number } | null>(null), stop = useRef<(() => void) | null>(null), room = useRef<HTMLDivElement>(null), [space, setSpace] = useState(0), [over, setOver] = useState<number | null>(null);
  const linking = useRef(false), savedRange = useRef<Range | null>(null), edit = useRef<{ cell: HTMLElement; at: Sel; text: PageText; input: () => void; finish: (cancel?: boolean) => void } | null>(null);
  // The page holds still while someone types on it, and for a moment after, so that a save that answers late cannot take the text or the next click away.
  const [frozen, freeze] = useState<string | null>(null), thaw = useRef<ReturnType<typeof setTimeout>>(undefined), page = frozen ?? html;
  const cb = useRef({ onSelect, text, onLocked, onKey, onDoc, onSet, page }), tops = useRef<{ width: number; at: Map<number, number> }>(undefined), [landed, setLanded] = useState<number[]>([]), [gap, setGap] = useState<number | null>(null); useEffect(() => { cb.current = { onSelect, text, onLocked, onKey, onDoc, onSet, page }; });
  useEffect(() => { const d = frame.current?.contentDocument; if (d?.body && dropping !== undefined) part(d, dropping ? gap : null, GAP); }, [gap, dropping]);
  useEffect(() => { const el = room.current; if (!fit || !el) return; const ro = new ResizeObserver(() => setSpace(el.clientWidth)); ro.observe(el); return () => ro.disconnect(); }, [fit]);
  const measure = useCallback(() => {
    const d = frame.current?.contentDocument; if (!d?.body) return; const next: typeof rects = {};
    // Measure content, not the frame, so the frame can also shrink.
    const h = Math.max(120, ...[...d.body.children].map((c) => c.getBoundingClientRect().bottom)) + (parseFloat(getComputedStyle(d.body).paddingBottom) || 0); setHeight(Math.ceil(h));
    setBoxes([...d.querySelectorAll<HTMLElement>('[data-g-mod]')].map((m) => { const r = m.getBoundingClientRect(); return { id: Number(m.dataset.gMod), top: r.top, height: r.height }; }));
    for (const e of d.querySelectorAll<HTMLElement>('[data-g-el]')) { const r = e.getBoundingClientRect(); next[e.dataset.gEl!] = { top: r.top, left: r.left, width: r.width, height: r.height }; }
    setRects(next);
  }, []);
  // Texts that do not read as the compiler drew them: the drawing, its styles, the saved words it was made from, and the words in it now.
  const cells = useRef(new Map<string, { at: Sel; html: string; styles: string[]; from: string; now: string }>());
  const touch = useCallback((cell: HTMLElement, at: Sel, t: PageText) => { const k = `${at.moduleId}:${at.elementId}`, c = cells.current.get(k) ?? { at, html: cell.innerHTML, styles: [...cell.children].map((x) => x.getAttribute('style') ?? ''), from: JSON.stringify(t.saved(at)), now: '' }; cells.current.set(k, c); return c; }, []);
  const paint = useCallback(() => {
    const d = frame.current?.contentDocument, t = cb.current.text; if (!d?.body || !t) return; const want = new Map(t.waiting().map((w) => [`${w.at.moduleId}:${w.at.elementId}`, w])); let changed = false;
    for (const k of new Set([...want.keys(), ...cells.current.keys()])) {
      const cell = d.querySelector<HTMLElement>(`[data-g-el="${k}"]`), w = want.get(k); if (!cell || cell === edit.current?.cell) continue;
      if (w) { const c = touch(cell, w.at, t), now = JSON.stringify(w.words); if (c.now !== now) { fill(cell, w.words, c.styles); c.now = now; changed = true; } continue; }
      // Nothing waits here any more. If the saved words are the ones this page was drawn from, the drawing is right again. If they are newer, a new page is on its way and has them.
      const c = cells.current.get(k)!; if (JSON.stringify(t.saved(c.at)) === c.from) { cell.innerHTML = c.html; cells.current.delete(k); changed = true; }
    }
    if (changed) measure();
  }, [measure, touch]);
  useEffect(() => { paint(); return text?.subscribe(paint); }, [text, paint]);
  useEffect(() => () => { clearTimeout(thaw.current); const e = edit.current; edit.current = null; if (e) e.text.send(e.at); }, []);
  const seen = useRef(''), picked = useRef('');
  // A move the page still has to make. It waits for half a second after the last press, and is dropped when someone scrolls by hand.
  const due = useRef<{ go: () => void; timer?: ReturnType<typeof setTimeout> }>(undefined), hold = useCallback(() => clearTimeout(due.current?.timer), []), wait = useCallback(() => { hold(); const d = due.current; if (d) d.timer = setTimeout(() => { due.current = undefined; d.go(); }, 560); }, [hold]);
  const ready = useCallback(() => {
    const d = frame.current?.contentDocument; if (!d) return; stop.current?.(); setEditing(null); linking.current = false; savedRange.current = null; cells.current.clear(); const open = edit.current; edit.current = null; if (open) open.text.send(open.at);
    const at = (t: EventTarget | null): Sel | null => { const n = t as HTMLElement | null, e = n?.closest?.<HTMLElement>('[data-g-el]'), m = n?.closest?.<HTMLElement>('[data-g-mod]'); return m ? { moduleId: Number(m.dataset.gMod), ...(e ? { elementId: Number(e.dataset.gEl!.split(':')[1]) } : {}) } : null; };
    const click = (e: Event) => { if ((e.target as HTMLElement).closest('a,button,summary,input')) e.preventDefault(); if ((e.target as HTMLElement).closest('[contenteditable]')) return; const s = at(e.target); picked.current = s ? `${s.moduleId}:${s.elementId ?? ''}` : ''; cb.current.onSelect?.(s); };
    const dbl = (e: Event) => {
      const s = at(e.target), t = cb.current.text; if (!s?.elementId || !t) return; const cell = d.querySelector<HTMLElement>(`[data-g-el="${s.moduleId}:${s.elementId}"]`)!; if (cell.isContentEditable) return;
      const words = t.open(s); if (!words) { cb.current.onLocked?.(s); return; }
      clearTimeout(thaw.current); freeze(cb.current.page); const c = touch(cell, s, t); let typed = false;
      fill(cell, words, c.styles); cell.contentEditable = 'true'; cell.style.outline = 'none';
      const input = () => { typed = true; t.type(s, read(cell)); }, blur = () => { if (!linking.current) finish(); };
      const key = (k: KeyboardEvent) => { if (k.key === 'Escape') { k.stopPropagation(); finish(true); } if (k.key === 'Enter' && (k.metaKey || k.ctrlKey)) finish(); }, paste = (p: ClipboardEvent) => { p.preventDefault(); d.execCommand('insertText', false, p.clipboardData?.getData('text/plain') ?? ''); };
      const finish = (cancel = false) => {
        if (edit.current?.cell !== cell) return; edit.current = null; linking.current = false; savedRange.current = null;
        cell.removeEventListener('input', input); cell.removeEventListener('keydown', key); cell.removeEventListener('paste', paste); cell.removeEventListener('blur', blur); cell.removeAttribute('contenteditable'); cell.blur(); setEditing(null);
        // Cancelling goes back to the words that were there when typing began, which may be some that are still not saved.
        c.now = typed && !cancel ? JSON.stringify(read(cell)) : ''; if (typed && cancel) t.type(s, words); else if (typed) t.send(s);
        paint(); thaw.current = setTimeout(() => { if (!edit.current) freeze(null); }, 600);
      };
      edit.current = { cell, at: s, text: t, input, finish };
      cell.addEventListener('input', input); cell.addEventListener('keydown', key); cell.addEventListener('paste', paste); cell.addEventListener('blur', blur);
      cell.focus(); caret(d, cell, e as MouseEvent); d.execCommand('defaultParagraphSeparator', false, 'p'); const r = cell.getBoundingClientRect(); setEditing({ top: r.top, left: r.left }); measure();
    };
    d.addEventListener('pointerdown', hold); d.addEventListener('pointerup', wait); d.addEventListener('pointercancel', () => { hold(); due.current = undefined; });
    d.addEventListener('click', click); d.addEventListener('dblclick', dbl); d.addEventListener('submit', (e) => e.preventDefault());
    d.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true })); return; } if (!(e.target as HTMLElement).closest?.('[contenteditable],input,textarea,select')) cb.current.onKey?.(e); }); if (cb.current.onSelect) { d.addEventListener('mouseover', (e) => setOver(at(e.target)?.moduleId ?? null)); d.documentElement.addEventListener('mouseleave', () => setOver(null)); }
    const ro = new ResizeObserver(measure); for (const c of d.body.children) ro.observe(c); for (const i of d.images) i.addEventListener('load', measure); stop.current = () => ro.disconnect(); paint(); measure(); cb.current.onDoc?.(d);
    // Moving parts are measured first and animated after, so the outlines are right from the start.
    const now = [...d.querySelectorAll<HTMLElement>('[data-g-mod]')].map((m) => ({ id: Number(m.dataset.gMod), top: m.getBoundingClientRect().top })), was = tops.current; tops.current = { width: innerWidth && d.documentElement.clientWidth, at: new Map(now.map((x) => [x.id, x.top])) };
    if (!was && cb.current.onSet) { const done = cb.current.onSet; if (calm()) done(); else void Promise.allSettled(assemble(d).map((a) => a.finished)).then(() => { measure(); done(); }); }
    else if (was && was.width === tops.current.width && !calm()) { setLanded(settle(d, was.at, now)); setTimeout(measure, 260); }
  }, [measure, paint, touch, hold, wait]);
  useEffect(() => () => stop.current?.(), []); useEffect(() => { const t = setTimeout(measure, 60); return () => clearTimeout(t); }, [width, measure, drawn]);
  const quotes = marks.flatMap((m) => (m.quote && m.elementId ? [{ at: { moduleId: m.moduleId, elementId: m.elementId }, quote: m.quote }] : [])), quoted = JSON.stringify(quotes); const [lines, setLines] = useState<Record<string, number>>({}); useEffect(() => { const d = frame.current?.contentDocument; if (!d?.body || (quoted === '[]' && !d.getElementById('g-quote'))) return; const next = underline(d, JSON.parse(quoted) as typeof quotes); setLines((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next)); }, [quoted, rects]);
  const run = (c: string, v?: string) => frame.current?.contentDocument?.execCommand(c, false, v), src = dark ? page.replaceAll('(prefers-color-scheme:dark)', 'all') : page;
  const beginLink = useCallback(() => {
    const d = frame.current?.contentDocument, cell = edit.current?.cell;
    linking.current = true;
    if (!d || !cell) return { href: allowedDomains?.[0] ? `https://${allowedDomains[0]}/` : 'https://', hasLink: false };
    const sel = d.getSelection();
    if (sel && sel.rangeCount > 0 && cell.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      savedRange.current = sel.getRangeAt(0).cloneRange();
      let n: Node | null = savedRange.current.commonAncestorContainer;
      while (n && n !== cell) {
        if (n.nodeType === 1 && (n as HTMLElement).tagName === 'A') {
          return { href: (n as HTMLAnchorElement).getAttribute('href') ?? 'https://', hasLink: true };
        }
        n = n.parentNode;
      }
    }
    return { href: allowedDomains?.[0] ? `https://${allowedDomains[0]}/` : 'https://', hasLink: false };
  }, [allowedDomains]);
  const endLink = useCallback((action: { kind: 'apply'; url: string } | { kind: 'remove' } | { kind: 'cancel' }) => {
    const d = frame.current?.contentDocument, cell = edit.current?.cell;
    linking.current = false;
    if (!d || !cell) return;
    cell.focus();
    const sel = d.getSelection();
    if (sel && savedRange.current && cell.contains(savedRange.current.commonAncestorContainer)) {
      sel.removeAllRanges();
      sel.addRange(savedRange.current);
    }
    if (action.kind === 'apply') {
      const clean = action.url.trim();
      const url = /^(https?:|mailto:|tel:|#|{{)/i.test(clean) ? clean : `https://${clean}`;
      if (sel && sel.rangeCount > 0 && sel.getRangeAt(0).collapsed) {
        let n: Node | null = sel.getRangeAt(0).commonAncestorContainer;
        let anchor: HTMLAnchorElement | null = null;
        while (n && n !== cell) { if (n.nodeType === 1 && (n as HTMLElement).tagName === 'A') { anchor = n as HTMLAnchorElement; break; } n = n.parentNode; }
        if (anchor) anchor.setAttribute('href', url);
        else d.execCommand('insertHTML', false, `<a href="${url.replace(/"/g, '&quot;')}">${url.replace(/</g, '&lt;')}</a>`);
      } else {
        d.execCommand('createLink', false, url);
      }
    } else if (action.kind === 'remove') {
      d.execCommand('unlink');
    }
    if (action.kind !== 'cancel') edit.current?.input();
  }, []);
  /** The link box lost the focus to something else. Going back to the text goes on with the text. Anything else ends it, and saves the words. */
  const leaveLink = useCallback(() => { const e = edit.current; if (!e || !linking.current) return; if (e.cell.ownerDocument.activeElement === e.cell && document.activeElement === frame.current) linking.current = false; else e.finish(); }, []);
  const rectOf = (s?: Sel | null) => (s ? (s.elementId ? rects[`${s.moduleId}:${s.elementId}`] : undefined) : undefined), sel = rectOf(selected), mod = boxes.find((b) => b.id === selected?.moduleId), hover = over !== null && over !== selected?.moduleId ? boxes.find((b) => b.id === over) : undefined, bad = flag && (rectOf(flag) ?? boxes.find((b) => b.id === flag.moduleId)), k = fit && space ? Math.min(1, space / width) : 1;
  // Where an edit was refused, the red outline is the only one. A green one under it would say the opposite.
  const red = !!bad && flag?.moduleId === selected?.moduleId && (!flag?.elementId || !selected?.elementId || flag.elementId === selected.elementId);
  // A mark stands beside the line it is about. Marks that would touch move down, so they always read from top to bottom.
  const boxOf = (x: Mark) => (x.elementId ? rects[`${x.moduleId}:${x.elementId}`] : undefined) ?? boxes.find((b) => b.id === x.moduleId), stood = new Map<Mark, number>(); { let last = -Infinity; for (const x of marks.map((m, i) => ({ m, i, y: lines[`${m.moduleId}:${m.elementId}:${m.quote}`] ?? boxOf(m)?.top })).filter((x) => x.y !== undefined).sort((a, b) => a.y! - b.y! || a.i - b.i)) { last = Math.max(x.y!, last + 32 / k); stood.set(x.m, last); } }
  // Choosing a section in the outline brings it into view. Anything already on screen stays put. A choice made on the page itself waits, because moving the page would make the second click of a double-click miss. A chosen text also gets room above it where the formatting floats.
  const to = sel ?? mod, words = !!sel, want = selected ? `${selected.moduleId}:${selected.elementId ?? ''}` : '';
  useEffect(() => {
    if (!want || !to || seen.current === want) { if (!want) seen.current = ''; return; } seen.current = want;
    const show = () => { const f = frame.current?.getBoundingClientRect(); if (!f || seen.current !== want) return; const top = f.top + to.top * k, { roof, floor } = clear(); if ((words ? top < roof + (innerWidth < 1024 ? 52 : 12) : top + to.height * k < roof + 48) || top > floor - 72) scrollBy({ top: top - roof - 64, behavior: calm() ? 'auto' : 'smooth' }); };
    hold(); due.current = undefined; if (picked.current === want) { due.current = { go: show }; wait(); } else show(); picked.current = '';
  }, [want, to, words, k, hold, wait]);
  // Only the page's own margin is free on a narrow screen, so there the actions fold into one button on its edge.
  const tight = !!space && (space - width * k) / 2 < 4 && innerWidth < 640, bar = 'flex items-center gap-0.5 rounded-xl bg-sheet p-1 shadow-lift motion-safe:animate-pop';
  return <div ref={room} className="w-full"><div className={`paper relative mx-auto ${className}`} style={{ width: width * k, height: height * k }} data-testid="canvas">
    {/* Outside the scaled page, because something sticky inside a scaled box sticks in the wrong place. */}
    {mod && tools && !editing && !dropping && !(red && tight) && (tight ? <div className="absolute z-10 grid size-11 place-items-center rounded-full bg-sheet shadow-lift" style={{ top: mod.top * k + 8, left: width * k - 26 }}>{tools(mod, true)}</div>
      : <div className="pointer-events-none absolute z-10" style={{ top: mod.top * k, height: mod.height * k, left: width * k + 8 }}><div className={`${bar} pointer-events-auto sticky top-[calc(var(--head,0px)+8px)] flex-col lg:top-[calc(var(--head,0px)+var(--bar,0px)+8px)]`}>{tools(mod, false)}</div></div>)}
    <div className="relative origin-top-left" style={{ width, height, ...(k < 1 ? { transform: `scale(${k})` } : {}) }}>
    <iframe ref={frame} title={title} srcDoc={src} sandbox="allow-same-origin" onLoad={ready} className="block border-0" style={{ width, height, pointerEvents: dropping ? 'none' : undefined }} />
    {margin && boxes.map((b) => <div key={b.id} className={`absolute right-full mr-3 flex w-9 flex-col items-end gap-1 pt-1`} style={{ top: b.top + 2, height: Math.max(0, b.height - 4) }}>{margin(b)}</div>)}
    {landed.map((id) => { const b = boxes.find((x) => x.id === id); return b && <div key={`l${id}`} className="pointer-events-none absolute inset-x-0 rounded-[4px] motion-safe:animate-glow" style={{ top: b.top, height: b.height }} />; })}
    {hover && !editing && !dropping && <div className="pointer-events-none absolute inset-x-0 rounded-[4px] shadow-[inset_0_0_0_1.5px_var(--color-act-line)]" style={{ top: hover.top, height: hover.height }} />}
    {mod && !dropping && !red && <div className={`pointer-events-none absolute inset-x-0 rounded-[4px] ${sel ? 'shadow-[inset_0_0_0_1px_var(--color-act-line)]' : 'shadow-[inset_0_0_0_2px_var(--color-bright),0_0_0_4px_#12b26b22]'}`} style={{ top: mod.top, height: mod.height }} />}
    {sel && !red && !editing && !dropping && <div className="pointer-events-none absolute rounded-[5px] border-2 border-bright shadow-[0_0_0_4px_#12b26b22]" style={{ top: sel.top - 3, left: sel.left - 3, width: sel.width + 6, height: sel.height + 5 }} />}
    {bad && <div className="pointer-events-none absolute rounded-[5px] border-2 border-stop" style={{ top: bad.top - 3, height: bad.height + 6, ...('left' in bad ? { left: (bad as { left: number }).left - 3, width: (bad as { width: number }).width + 6 } : { left: 0, right: 0 }) }}><span aria-hidden className="absolute -top-3 -right-3 grid size-6 place-items-center rounded-full bg-stop text-white shadow-[0_0_0_2px_#fff]"><Icon n="alert" size={13} /></span></div>}
    {bad && fix && !editing && <div key={resetKey} ref={reveal} className="absolute z-20" style={{ top: bad.top + bad.height + 10, left: 'left' in bad ? Math.max(0, (bad as { left: number }).left - 3) : 16, ...(k < 1 ? { scale: 1 / k, transformOrigin: 'top left' } : {}) }}>{fix}</div>}
    {editing && (bench && innerWidth >= 1024 ? createPortal(<Format run={run} beginLink={beginLink} endLink={endLink} leaveLink={leaveLink} allowedDomains={allowedDomains} className="motion-safe:animate-pop" />, bench) : <div className="absolute z-10" style={{ top: Math.max(0, editing.top - 50 / k), left: 0, width: width * k, ...(k < 1 ? { scale: 1 / k, transformOrigin: 'top left' } : {}) }}><Format run={run} beginLink={beginLink} endLink={endLink} leaveLink={leaveLink} allowedDomains={allowedDomains} className={`${bar} w-fit max-w-full`} /></div>)}
    {marks.map((m) => { const r = boxOf(m); return r && <div key={`${m.tone}${m.n}`} className="contents">{m.edge && 'left' in r && <div aria-hidden className="pointer-events-none absolute w-[3px] rounded-full bg-act" style={{ top: r.top, height: r.height, left: (r as { left: number }).left - 12 }} />}{m.ring && <div aria-hidden className={`pointer-events-none absolute rounded-[4px] ${RING[m.tone]}`} style={{ top: r.top - 2, height: r.height + 2, ...('left' in r ? { left: (r as { left: number }).left - 3, width: (r as { width: number }).width + 6 } : { left: 0, right: 0 }) }} />}<button type="button" aria-label={m.label ?? `Go to note ${m.n}`} title={m.label ?? `Note ${m.n}`} onClick={() => onSelect?.({ moduleId: m.moduleId, ...(m.elementId ? { elementId: m.elementId } : {}) })} className={`absolute -right-3.5 grid h-7 min-w-7 place-items-center rounded-full rounded-bl-[4px] px-1 text-xs font-bold pointer-coarse:after:absolute pointer-coarse:after:-inset-2 ${LOOK[m.tone]} ${m.tone === 'skip' ? 'shadow-[0_0_0_1.5px_var(--color-edge)]' : 'shadow-[0_0_0_3px_#fff,var(--shadow-lift)]'}`} style={{ top: stood.get(m) ?? r.top, ...(k < 1 ? { scale: 1 / k } : {}) }}>{m.n}</button></div>; })}
    {callout && !dropping && (() => { const r = rectOf(callout.at) ?? boxes.find((b) => b.id === callout.at.moduleId); return r && <div key={`${callout.at.moduleId}:${callout.at.elementId ?? ''}`} ref={reveal} className="absolute z-20" style={{ top: r.top + r.height + 10, left: 'left' in r ? Math.max(0, Math.min((r as { left: number }).left - 3, width - 340 / k)) : 16, ...(k < 1 ? { scale: 1 / k, transformOrigin: 'top left' } : {}) }}>{callout.body}</div>; })()}
    {dropping && boxes.map((b, i) => (dropAfterHeader?.(b.id) ?? true) && <Drop key={b.id} box={b} shift={gap !== null && i > boxes.findIndex((x) => x.id === gap) ? GAP : 0} onOver={setGap} />)}
  </div></div></div>;
}
const GAP = 84;
const LOOK = { pencil: 'bg-act text-white', stop: 'bg-stop text-white', ink: 'bg-ink text-white', skip: 'bg-sheet text-soft', wait: 'bg-wait text-white' }, RING = { pencil: 'shadow-[0_0_0_2px_var(--color-act-line)]', stop: 'shadow-[0_0_0_2px_var(--color-stop)]', ink: 'shadow-[0_0_0_2px_#1a211d66]', skip: 'outline-2 outline-dashed outline-edge', wait: 'shadow-[0_0_0_2px_var(--color-wait-line)]' };
/** Marks exact words with the browser's own highlighter, which leaves the email's markup alone. Browsers without it still show the numbered pins. */
function underline(d: Document, list: { at: Sel; quote: string }[]): Record<string, number> {
  const lines: Record<string, number> = {};
  const w = d.defaultView as (Window & { Highlight?: new (...r: Range[]) => object; CSS?: { highlights?: Map<string, object> } }) | null, all = w?.CSS?.highlights; if (!w?.Highlight || !all) return lines; all.delete('galley'); if (!list.length) return lines;
  if (!d.getElementById('g-quote')) { const s = d.createElement('style'); s.id = 'g-quote'; s.textContent = '::highlight(galley){background-color:#ffe9a8;color:#1a211d;text-decoration:underline 2px #805300}'; d.head.append(s); }
  const found: Range[] = []; for (const { at, quote } of list) { const el = d.querySelector(`[data-g-el="${at.moduleId}:${at.elementId}"]`); if (!el) continue; const t = d.createTreeWalker(el, 4), parts: { n: Node; from: number }[] = []; let text = ''; while (t.nextNode()) { parts.push({ n: t.currentNode, from: text.length }); text += t.currentNode.textContent; }
    const i = text.indexOf(quote); if (i < 0) continue; const put = (x: number, end: boolean) => { const p = parts.findLast((y) => (end ? y.from < x : y.from <= x))!; return [p.n, x - p.from] as const; }, r = d.createRange(); r.setStart(...put(i, false)); r.setEnd(...put(i + quote.length, true)); found.push(r); const box = r.getClientRects()[0]; if (box) lines[`${at.moduleId}:${at.elementId}:${quote}`] = box.top - 4; }
  if (found.length) all.set('galley', new w.Highlight(...found)); return lines;
}
/** The part of the window where the page can be seen: under whatever is stuck to the top, and above the Ask bar and the switch at the bottom of a phone. Read each time, because fonts and names change their height. */
export function clear() {
  // The side navigation is stuck too, but it runs the full height and stands beside the page.
  const stuck = [...document.querySelectorAll<HTMLElement>('[data-roof]')].filter((e) => getComputedStyle(e).position === 'sticky').map((e) => e.getBoundingClientRect()).filter((r) => r.height < innerHeight / 2).map((r) => r.bottom);
  const under = [...document.querySelectorAll<HTMLElement>('[data-over-page]')].map((e) => e.getBoundingClientRect()).filter((r) => r.height).map((r) => r.top);
  return { roof: Math.max(0, ...stuck), floor: Math.min(innerHeight, ...under) };
}
/** Brings a card into view. The page may still be finding its height when the card appears, so it looks again until things settle, and stops as soon as the person scrolls, taps or types. */
const reveal = (el: HTMLElement | null) => {
  if (!el) return; let mine = true; const events = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const, stop = () => { mine = false; for (const e of events) removeEventListener(e, stop, true); };
  const look = () => { if (!mine || !el.isConnected) return; const r = el.getBoundingClientRect(), { roof, floor } = clear(), by = r.bottom > floor - 16 ? Math.min(r.bottom - floor + 16, r.top - roof - 16) : r.top < roof + 16 ? r.top - roof - 16 : 0; if (Math.abs(by) > 1) scrollBy({ top: by, behavior: calm() ? 'auto' : 'smooth' }); };
  for (const e of events) addEventListener(e, stop, { capture: true, passive: true }); requestAnimationFrame(look); setTimeout(look, 350); setTimeout(() => { look(); stop(); }, 800);
};
/** Text formatting. Pressing a button must not take focus from the text, because leaving the text saves it. */
function Format({ run, beginLink, endLink, leaveLink, allowedDomains, className }: { run: (c: string, v?: string) => void; beginLink: () => { href: string; hasLink: boolean }; endLink: (a: { kind: 'apply'; url: string } | { kind: 'remove' } | { kind: 'cancel' }) => void; leaveLink: () => void; allowedDomains?: string[]; className: string }) {
  const [linkOpen, setLinkOpen] = useState(false), [url, setUrl] = useState('https://'), [hasLink, setHasLink] = useState(false), inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (linkOpen) requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.select(); }); }, [linkOpen]);
  const openLink = () => {
    if (linkOpen) { setLinkOpen(false); endLink({ kind: 'cancel' }); return; }
    const info = beginLink();
    setUrl(info.href); setHasLink(info.hasLink); setLinkOpen(true);
  };
  const apply = () => { if (!url.trim() || url.trim() === 'https://') return; setLinkOpen(false); endLink({ kind: 'apply', url }); };
  const remove = () => { setLinkOpen(false); endLink({ kind: 'remove' }); };
  const cancel = () => { setLinkOpen(false); endLink({ kind: 'cancel' }); };
  const list: [string, IconName, () => void][] = [['Bold', 'bold', () => run('bold')], ['Italic', 'italic', () => run('italic')], ['Heading', 'heading', () => run('formatBlock', 'h2')], ['Text', 'para', () => run('formatBlock', 'p')], ['List', 'list', () => run('insertUnorderedList')], ['Link', 'link', openLink]];
  return (
    <div className="relative">
      <div role="toolbar" aria-label="Text formatting" data-format className={`flex items-center gap-0.5 ${className}`}>
        {list.map(([label, icon, act]) => <IconButton key={label} label={label} icon={icon} on={label === 'Link' ? linkOpen : undefined} onMouseDown={(e) => e.preventDefault()} onClick={act} />)}
        <span className="px-2 text-xs whitespace-nowrap text-soft max-sm:hidden">Esc cancels</span>
      </div>
      {linkOpen && (
        <div
          role="region"
          aria-label="Insert link"
          data-layer
          className="absolute top-full left-0 z-30 mt-1.5 w-72 max-w-[calc(100vw-2rem)] space-y-2 rounded-xl bg-sheet p-3 shadow-lift motion-safe:animate-pop"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); } }}
          onBlur={(e) => { const box = e.currentTarget; if (box.contains(e.relatedTarget)) return; setTimeout(() => { if (box.isConnected && document.hasFocus() && !box.contains(document.activeElement)) { setLinkOpen(false); leaveLink(); } }); }}
        >
          <label className="block text-xs font-semibold text-ink-2">
            Link URL
            <input ref={inputRef} type="url" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } }} placeholder="https://…" className="field mt-1 !py-1 text-sm" />
          </label>
          {!!allowedDomains?.length && (
            <div className="flex flex-wrap gap-1">
              {allowedDomains.slice(0, 5).map((d) => (
                <button key={d} type="button" onClick={() => { setUrl(`https://${d}/`); inputRef.current?.focus(); }} className="rounded-md bg-well px-1.5 py-0.5 font-mono text-xs text-act-dark hover:bg-act-wash">{d}</button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button small onClick={apply} disabled={!url.trim() || url.trim() === 'https://'}>Apply</Button>
            {hasLink && <Button small look="stop" onClick={remove}>Remove link</Button>}
            <Button small look="quiet" className="ml-auto" onClick={cancel}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}
/** The place a section would land. The page opens to make room for it, and the places below move down with their sections. */
function Drop({ box, shift, onOver }: { box: Box; shift: number; onOver: (id: number | null) => void }) { const { setNodeRef, isOver } = useDroppable({ id: `drop:${box.id}` }); useEffect(() => { if (!isOver) return; onOver(box.id); return () => onOver(null); }, [isOver, box.id, onOver]); return <div ref={setNodeRef} className="absolute inset-x-0 z-20" style={{ top: box.top - 22 + shift, height: isOver ? 44 + GAP : 44 }}>{isOver ? <div className="absolute inset-x-2 flex items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-act bg-act-wash font-semibold text-act-dark motion-safe:animate-pop" style={{ top: 28, height: GAP - 12 }}><Icon n="plus" size={15} /><span>Place here</span></div> : <div className="absolute inset-x-0 top-[21px] h-0.5 rounded-full bg-act-line" />}</div>; }
