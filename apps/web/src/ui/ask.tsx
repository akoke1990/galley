'use client';
import { useEffect, useId, useRef, useState } from 'react'; import { elementsOf } from '@/lib/doc'; import { isLocked } from '@/lib/suggest'; import type { Sel } from './builder/canvas'; import { Icon } from './icons'; import { Button, Note } from './kit'; import { Waiting } from './suggest'; import { useSpace } from './workspace';

let queuedPrompt: string | null = null;
const PREFILL_EVENT = 'galley:prefill-ask';

export const focusAsk = () => { const t = document.getElementById('ask-galley') as HTMLTextAreaElement | null; t?.focus({ preventScroll: true }); return !!t; };
/** Pre-fills `#ask-galley` with a follow-up prompt (works immediately or as soon as AskBar mounts after closing suggestions). */
export const prefillAsk = (prompt: string) => {
  queuedPrompt = prompt;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<string>(PREFILL_EVENT, { detail: prompt }));
};

/** One box for changing the page in words. It follows the selection, says what it will and will not touch, and never saves anything itself. */
export function AskBar({ sel, onClear }: { sel: Sel | null; onClear: () => void }) {
  const { doc, audience, suggest, email } = useSpace(), [text, setText] = useState(''), [here, setHere] = useState(false), [solo, setSolo] = useState<{ at: string; on: boolean } | null>(null), box = useRef<HTMLTextAreaElement>(null), wrap = useRef<HTMLFormElement>(null), hint = useId();
  const mod = doc.modules.find((m) => m.id === sel?.moduleId), el = mod && elementsOf(mod).find((e) => e.id === sel?.elementId), locked = isLocked(mod, sel?.elementId), name = el ? `${mod!.name}, ${(el.name ?? el.type).toLowerCase()}` : mod?.name, busy = !!suggest.asking;
  // Naming the choice makes this box taller. On a small screen that would cover the spot just tapped, so it waits until a double tap would be over.
  const chosen = !!name, [named, setNamed] = useState(chosen); useEffect(() => { const t = setTimeout(() => setNamed(chosen), chosen ? 520 : 0); return () => clearTimeout(t); }, [chosen]);
  // Apply any refinement prompt handed over from the suggestion ledger.
  useEffect(() => {
    const apply = (prompt: string) => {
      queuedPrompt = null;
      setText(prompt);
      setHere(true);
      requestAnimationFrame(() => {
        const b = box.current;
        if (!b) return;
        b.focus({ preventScroll: true });
        b.setSelectionRange(prompt.length, prompt.length);
      });
    };
    if (queuedPrompt) apply(queuedPrompt);
    const onPrefill = (e: Event) => { const d = (e as CustomEvent<string>).detail; if (d) apply(d); };
    window.addEventListener(PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(PREFILL_EVENT, onPrefill);
  }, []);
  // Someone looking at one audience is usually writing for it, as in the Edit panel.
  const seg = (mod ? [mod] : doc.modules).flatMap((m) => m.dynamic?.set.segments.filter((s) => s.id === audience.selection[m.dynamic!.set.id]) ?? [])[0], key = `${sel?.moduleId}:${sel?.elementId}:${audience.key}`, only = !!seg && (solo?.at === key ? solo.on : !!mod?.dynamic);
  useEffect(() => { const t = box.current; if (!t) return; t.style.height = 'auto'; t.style.height = `${Math.min(140, t.scrollHeight)}px`; }, [text]);
  const go = () => { const instruction = text.trim(); if (instruction.length < 3 || locked || busy) return; const target = { ...(mod ? { module_id: mod.id } : {}), ...(el ? { element_id: el.id } : {}), ...(only ? { audience: seg!.id } : {}) }; void suggest.ask({ kind: 'propose', said: instruction, body: { instruction, preview_variant: audience.key, ...(Object.keys(target).length ? { target } : {}) } }); };
  const movable = doc.modules.filter((m) => m.role === 'content'), last = movable.at(-1), ideas = ['Make it shorter', 'Use plainer words', ...(mod || only || !last || email.source_id || movable.length < 2 ? ['Replace “this” with “that”'] : [`Set the ${doc.channel === 'email' ? 'subject' : 'headline'} to “…”`, `Move the ${last.name.toLowerCase()} to the top`])];
  const use = (x: string) => { const t = x.replace(/[“”]/g, '"'); setText(t); requestAnimationFrame(() => { const b = box.current; if (!b) return; b.focus(); const m = /"(…|this)"/.exec(t); if (m) b.setSelectionRange(m.index + 1, m.index + 1 + m[1]!.length); }); };
  const row = 'flex min-h-7 items-center rounded-lg text-xs font-semibold max-sm:mb-1', open = here || !!text || busy;
  return <form ref={wrap} aria-label="Ask Galley" tabIndex={-1} data-return onSubmit={(e) => { e.preventDefault(); go(); }} onFocus={() => setHere(true)} onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget)) setHere(false); }} className="mx-auto w-full max-w-[46rem] space-y-2 px-4 py-1.5 outline-none max-sm:px-3">
    <Waiting kinds={['propose']} what={only ? `Writing for ${seg!.name}` : 'Reading the page and writing changes'}>You will choose what to keep. Nothing is saved yet.</Waiting>{locked && here && <Note tone="wait">An admin locked this part, so nothing can change it. Choose another part, or ask about the whole page.</Note>}
    <div className="flex flex-wrap items-end gap-2 rounded-xl bg-well sm:flex-nowrap py-0.5 pr-1 pl-3 shadow-[inset_0_0_0_1px_var(--color-line)] transition-shadow duration-150 focus-within:bg-sheet focus-within:shadow-[inset_0_0_0_2px_var(--color-act)] hover:not-focus-within:shadow-[inset_0_0_0_1px_var(--color-edge)]"><Icon n="spark" className="mb-3 text-act max-sm:order-1" />{((name && named) || (seg && open)) && <div className="flex min-w-0 items-center gap-1.5 self-center max-sm:basis-full sm:max-w-[55%] sm:shrink-0">{name && named && <span className={`${row} min-w-0 gap-1 bg-act-wash pl-2.5 text-act-dark`}>{locked && <Icon n="lock" size={12} />}<span className="truncate">Only {name}</span><button type="button" aria-label="Ask about the whole page" onClick={() => { onClear(); box.current?.focus({ preventScroll: true }); }} className="grid size-7 shrink-0 place-items-center rounded-lg hover:bg-act-line/50"><Icon n="close" size={11} /></button></span>}{seg && <button type="button" aria-pressed={only} onClick={() => setSolo({ at: key, on: !only })} className={`${row} shrink-0 gap-1.5 px-2.5 ${only ? 'bg-act-wash text-act-dark' : 'text-soft shadow-[inset_0_0_0_1px_var(--color-line)]'}`}><Icon n={only ? 'check' : 'segments'} size={13} />Only for {seg.name}</button>}</div>}<textarea ref={box} id="ask-galley" rows={1} maxLength={1000} aria-label="Ask Galley to change the page" aria-describedby={hint} aria-keyshortcuts="/" disabled={busy} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); go(); } if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur(); } }} placeholder={name ? 'Ask for a change' : 'Ask for a change to this page'} className="min-h-10 min-w-0 flex-1 resize-none max-sm:order-1 bg-transparent py-2 outline-none placeholder:text-soft" />{open ? <Button type="submit" small busy={busy} disabled={text.trim().length < 3 || locked} className="mb-1 max-sm:order-1">Suggest</Button> : <kbd aria-hidden className="mr-2 mb-2.5 rounded-md bg-desk px-1.5 font-sans text-xs text-soft max-lg:hidden">/</kbd>}</div>
    <p id={hint} className="sr-only">Press Enter to ask, or Shift and Enter for a new line. Suggestions are not saved until you accept them.</p>{here && !text && !busy && <ul aria-label="Examples" className="flex flex-wrap gap-1.5">{ideas.map((x) => <li key={x}><button type="button" onClick={() => use(x)} className="min-h-7 rounded-lg bg-well px-2.5 text-left text-sm text-ink-2 hover:bg-act-wash hover:text-act-dark">{x}</button></li>)}</ul>}</form>;
}
