import { useEffect } from 'react';

/** Whether two versions of a document mean the same thing. The database gives an object's keys back in its own order, so comparing JSON text calls a saved document unsaved. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => same(x, (b as unknown[])[i]));
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  // A key that is missing and a key that is undefined are the same thing once saved.
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => same(x[k], y[k]));
}
/** Asks before the tab closes while something is unsaved. */
export function useLeaveWarning(unsaved: boolean) {
  useEffect(() => { if (!unsaved) return; const f = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener('beforeunload', f); return () => removeEventListener('beforeunload', f); }, [unsaved]);
}
