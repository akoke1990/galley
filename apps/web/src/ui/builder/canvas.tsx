'use client';
import { useDroppable } from '@dnd-kit/core'; import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { RichBlock } from '@galley/ast'; import { fill, read } from '@/lib/rich';
export interface Sel { moduleId: number; elementId?: number }
export interface Box { id: number; top: number; height: number }
export interface Mark { moduleId: number; elementId?: number; n: number; tone: 'pencil' | 'stop' }
interface Props { html: string; width: number; dark?: boolean; selected?: Sel | null; onSelect?: (s: Sel | null) => void; marks?: Mark[]; dropping?: boolean; dropAfterHeader?: (id: number) => boolean; tools?: (b: Box) => ReactNode; textOf?: (s: Sel) => RichBlock[] | null; onText?: (s: Sel, blocks: RichBlock[]) => void; onLocked?: (s: Sel) => void; title: string }
/** Shows the compiler's real output. The frame runs no scripts; the parent only reads positions and hosts inline editing. */
export function Canvas({ html, width, dark, selected, onSelect, marks = [], dropping, dropAfterHeader, tools, textOf, onText, onLocked, title }: Props) {
  const frame = useRef<HTMLIFrameElement>(null), [height, setHeight] = useState(600), [boxes, setBoxes] = useState<Box[]>([]), [rects, setRects] = useState<Record<string, { top: number; left: number; width: number; height: number }>>({}), [editing, setEditing] = useState<{ top: number; left: number } | null>(null), stop = useRef<(() => void) | null>(null);
  const cb = useRef({ onSelect, textOf, onText, onLocked }); useEffect(() => { cb.current = { onSelect, textOf, onText, onLocked }; });
  const measure = useCallback(() => {
    const d = frame.current?.contentDocument; if (!d?.body) return; const next: typeof rects = {};
    // Measure content, not the frame, so the frame can also shrink.
    const h = Math.max(120, ...[...d.body.children].map((c) => c.getBoundingClientRect().bottom)); setHeight(Math.ceil(h));
    setBoxes([...d.querySelectorAll<HTMLElement>('[data-g-mod]')].map((m) => { const r = m.getBoundingClientRect(); return { id: Number(m.dataset.gMod), top: r.top, height: r.height }; }));
    for (const e of d.querySelectorAll<HTMLElement>('[data-g-el]')) { const r = e.getBoundingClientRect(); next[e.dataset.gEl!] = { top: r.top, left: r.left, width: r.width, height: r.height }; }
    setRects(next);
  }, []);
  const ready = useCallback(() => {
    const d = frame.current?.contentDocument; if (!d) return; stop.current?.(); setEditing(null);
    const at = (t: EventTarget | null): Sel | null => { const n = t as HTMLElement | null, e = n?.closest?.<HTMLElement>('[data-g-el]'), m = n?.closest?.<HTMLElement>('[data-g-mod]'); return m ? { moduleId: Number(m.dataset.gMod), ...(e ? { elementId: Number(e.dataset.gEl!.split(':')[1]) } : {}) } : null; };
    const click = (e: Event) => { if ((e.target as HTMLElement).closest('a,button,summary,input')) e.preventDefault(); if ((e.target as HTMLElement).closest('[contenteditable]')) return; cb.current.onSelect?.(at(e.target)); };
    const dbl = (e: Event) => {
      const s = at(e.target); if (!s?.elementId || !cb.current.textOf) return; const cell = d.querySelector<HTMLElement>(`[data-g-el="${s.moduleId}:${s.elementId}"]`)!; if (cell.isContentEditable) return;
      const blocks = cb.current.textOf(s); if (!blocks) { cb.current.onLocked?.(s); return; }
      const styles = [...cell.children].map((c) => c.getAttribute('style') ?? ''), before = cell.innerHTML; let cancelled = false;
      fill(cell, blocks, styles); const start = JSON.stringify(read(cell)); cell.contentEditable = 'true'; cell.style.outline = 'none'; cell.focus(); d.execCommand('defaultParagraphSeparator', false, 'p'); const r = cell.getBoundingClientRect(); setEditing({ top: r.top, left: r.left }); measure();
      const key = (k: KeyboardEvent) => { if (k.key === 'Escape') { cancelled = true; cell.blur(); } if (k.key === 'Enter' && (k.metaKey || k.ctrlKey)) cell.blur(); }, paste = (p: ClipboardEvent) => { p.preventDefault(); d.execCommand('insertText', false, p.clipboardData?.getData('text/plain') ?? ''); };
      cell.addEventListener('keydown', key); cell.addEventListener('paste', paste);
      cell.addEventListener('blur', () => { cell.removeEventListener('keydown', key); cell.removeEventListener('paste', paste); cell.removeAttribute('contenteditable'); setEditing(null); const now = read(cell); if (cancelled || JSON.stringify(now) === start) cell.innerHTML = before; else cb.current.onText?.(s, now); }, { once: true });
    };
    d.addEventListener('click', click); d.addEventListener('dblclick', dbl); d.addEventListener('submit', (e) => e.preventDefault());
    const ro = new ResizeObserver(measure); for (const c of d.body.children) ro.observe(c); for (const i of d.images) i.addEventListener('load', measure); stop.current = () => ro.disconnect(); measure();
  }, [measure]);
  useEffect(() => () => stop.current?.(), []); useEffect(() => { const t = setTimeout(measure, 60); return () => clearTimeout(t); }, [width, measure]);
  const run = (c: string, v?: string) => frame.current?.contentDocument?.execCommand(c, false, v), src = dark ? html.replaceAll('(prefers-color-scheme:dark)', 'all') : html;
  const sel = selected && (selected.elementId ? rects[`${selected.moduleId}:${selected.elementId}`] : undefined), mod = boxes.find((b) => b.id === selected?.moduleId);
  return <div className="relative mx-auto bg-white shadow-sm" style={{ width, height }} data-testid="canvas">
    <iframe ref={frame} title={title} srcDoc={src} sandbox="allow-same-origin" onLoad={ready} className="block border-0" style={{ width, height, pointerEvents: dropping ? 'none' : undefined }} />
    {mod && <div className="pointer-events-none absolute inset-x-0 border-2 border-pencil/60" style={{ top: mod.top, height: mod.height }} />}
    {sel && <div className="pointer-events-none absolute border-2 border-pencil" style={{ top: sel.top - 3, left: sel.left - 3, width: sel.width + 6, height: sel.height + 4 }} />}
    {mod && tools && !editing && <div className="absolute z-10 flex gap-0.5 rounded-[5px] border border-edge bg-sheet p-0.5 shadow" style={{ top: Math.max(4, mod.top + 4), right: 4 }}>{tools(mod)}</div>}
    {editing && <div role="toolbar" aria-label="Text formatting" className="absolute z-10 flex gap-0.5 rounded-[5px] border border-edge bg-sheet p-0.5 text-sm shadow" style={{ top: Math.max(0, editing.top - 40), left: editing.left }}>{([['Bold', () => run('bold')], ['Italic', () => run('italic')], ['Heading', () => run('formatBlock', 'h2')], ['Text', () => run('formatBlock', 'p')], ['List', () => run('insertUnorderedList')], ['Link', () => { const u = window.prompt('Link address (https://…)'); if (u) run('createLink', u); }]] as const).map(([l, f]) => <button key={l} type="button" className="rounded px-1.5 py-0.5 hover:bg-well" onMouseDown={(e) => { e.preventDefault(); f(); }}>{l}</button>)}</div>}
    {marks.map((m) => { const r = m.elementId ? rects[`${m.moduleId}:${m.elementId}`] : boxes.find((b) => b.id === m.moduleId); return r && <button key={m.n} type="button" aria-label={`Go to note ${m.n}`} onClick={() => onSelect?.({ moduleId: m.moduleId, ...(m.elementId ? { elementId: m.elementId } : {}) })} className={`absolute -right-3 grid size-6 place-items-center rounded-full font-mono text-xs font-semibold text-white shadow ${m.tone === 'stop' ? 'bg-stop' : 'bg-act'}`} style={{ top: r.top }}>{m.n}</button>; })}
    {dropping && boxes.map((b) => (dropAfterHeader?.(b.id) ?? true) && <Drop key={b.id} box={b} />)}
  </div>;
}
function Drop({ box }: { box: Box }) { const { setNodeRef, isOver } = useDroppable({ id: `drop:${box.id}` }); return <div ref={setNodeRef} className="absolute inset-x-0 z-20 grid place-items-center" style={{ top: box.top - 22, height: 44 }}><div className={`w-full rounded text-center text-xs font-semibold ${isOver ? 'bg-act py-1.5 text-white' : 'h-1 bg-pencil/70'}`}>{isOver && 'Place here'}</div></div>; }
