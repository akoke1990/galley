/** Motion for the page being built. The frame runs no scripts, so the parent plays these. All of them can be cut short, and none of them runs for people who ask for less motion. */
export const calm = () => typeof matchMedia === 'undefined' || matchMedia('(prefers-reduced-motion: reduce)').matches;
const OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)', mods = (d: Document) => [...d.querySelectorAll<HTMLElement>('[data-g-mod]')];
/** Sets the page one section at a time, top to bottom, in about a second and a half however many there are. */
export function assemble(d: Document): Animation[] { const all = mods(d), gap = Math.min(150, 1000 / Math.max(1, all.length)); return all.map((m, i) => m.animate([{ transform: `translateY(${90 + i * 8}px) rotate(${i % 2 ? 0.8 : -0.8}deg)`, opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: 'none', opacity: 1 }], { duration: 480, delay: 80 + i * gap, easing: OUT, fill: 'backwards' })); }
/** After an edit, sections slide from where they were to where they are. A new one settles into its place. */
export function settle(d: Document, was: Map<number, number>, now: { id: number; top: number }[]): number[] {
  const fresh: number[] = []; for (const m of mods(d)) { const id = Number(m.dataset.gMod), a = was.get(id), b = now.find((x) => x.id === id)?.top ?? 0; if (a === undefined) { fresh.push(id); m.animate([{ transform: 'scale(1.03) translateY(-10px)' }, { transform: 'none' }], { duration: 220, easing: OUT }); } else if (Math.abs(a - b) > 1) m.animate([{ transform: `translateY(${a - b}px)` }, { transform: 'none' }], { duration: 220, easing: OUT }); } return fresh;
}
/** Opens a real gap above one section while something is held over it. */
export const part = (d: Document, before: number | null, gap: number) => { const all = mods(d), at = before === null ? -1 : all.findIndex((m) => Number(m.dataset.gMod) === before); all.forEach((m, i) => { m.style.transition = calm() ? '' : `transform 160ms ${OUT}`; m.style.transform = at >= 0 && i >= at ? `translateY(${gap}px)` : ''; }); };
/** Turns the page into another audience's version by replacing only the parts that differ. False when the two do not line up, so the caller redraws. */
export function morph(d: Document, html: string): boolean {
  const next = new DOMParser().parseFromString(html, 'text/html'), css = (x: Document) => [...x.querySelectorAll('style')].map((s) => s.textContent).join(), a = mods(d), b = mods(next); if (css(d) !== css(next) || a.length !== b.length || a.some((m, i) => m.dataset.gMod !== b[i]!.dataset.gMod)) return false;
  const show = (n: HTMLElement) => { if (!calm()) { n.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: 340, easing: OUT }); n.animate([{ backgroundColor: '#b5f3d0' }, { backgroundColor: '#b5f3d000' }], { duration: 900, easing: 'ease-out' }); } };
  const plain = (m: HTMLElement) => { const c = m.cloneNode(true) as HTMLElement; c.querySelectorAll('[style=""]').forEach((x) => x.removeAttribute('style')); return c.outerHTML; };
  a.forEach((m, i) => { const n = b[i]!; if (plain(m) === plain(n)) return; const els = [...m.querySelectorAll<HTMLElement>('[data-g-el]')], to = [...n.querySelectorAll<HTMLElement>('[data-g-el]')]; if (els.length === to.length && els.every((e, k) => e.dataset.gEl === to[k]!.dataset.gEl)) els.forEach((e, k) => { if (e.outerHTML !== to[k]!.outerHTML) { const c = d.importNode(to[k]!, true); e.replaceWith(c); show(c); } }); if (plain(m) !== plain(n)) { const c = d.importNode(n, true); m.replaceWith(c); show(c); } });
  return true;
}

/** Fills the same signature in for someone else. Only what differs between the two people moves, so the eye goes to what changed. */
export function turn(d: Document, html: string, way = 1): void {
  const next = new DOMParser().parseFromString(html, 'text/html'), spot = (e: HTMLElement) => ({ html: e.outerHTML, top: e.getBoundingClientRect().top }), was = new Map([...d.querySelectorAll<HTMLElement>('[data-g-el]')].map((e) => [e.dataset.gEl!, spot(e)]));
  d.body.replaceChildren(...[...next.body.childNodes].map((n) => d.importNode(n, true))); if (calm() || !was.size) return;
  for (const e of d.querySelectorAll<HTMLElement>('[data-g-el]')) {
    const a = was.get(e.dataset.gEl!), b = spot(e);
    if (a?.html !== b.html) e.animate([{ transform: `translateX(${way * 14}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 240, easing: OUT });
    else if (Math.abs(a.top - b.top) > 1) e.animate([{ transform: `translateY(${a.top - b.top}px)` }, { transform: 'none' }], { duration: 240, easing: OUT });
  }
}
