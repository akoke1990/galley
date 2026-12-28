import { useSyncExternalStore } from 'react';
const at = '(min-width: 1024px)', sub = (f: () => void) => { const m = matchMedia(at); m.addEventListener('change', f); return () => m.removeEventListener('change', f); };
/** True where a page and its side panel stand next to each other. Below that they take turns, so each has to say everything itself. */
export const useWide = () => useSyncExternalStore(sub, () => matchMedia(at).matches, () => true);
