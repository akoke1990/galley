import { GalleyError } from '@galley/governance';
import { fetchPublicUrl } from './assets.js';

const MAX_REDIRECTS = 4, NOT_PUBLIC = 'Galley found no public https website at that address.';
/** The page, or why there is none, in words for the person who typed the address. */
export type SiteRead = { html: string; url: string } | { problem: string };

/**
 * Reads one public web page. Most sites redirect a bare address, such as acme.com, to another one, so redirects are
 * followed. Each hop goes through the same public-address check as the first, so a site can't lead Galley into a
 * private network.
 */
export async function readSite(address: string, signal: AbortSignal = AbortSignal.timeout(10_000), get: typeof fetchPublicUrl = fetchPublicUrl): Promise<SiteRead> {
  try {
    let url = secure(address);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const r = await get(url, { signal, headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': 'Galley' } });
      const next = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
      if (next) { url = secure(new URL(next, url).toString()); continue; }
      if (!r.ok) return { problem: `The site answered with an error (${r.status}).` };
      if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(r.headers.get('content-type') ?? 'text/html')) return { problem: 'That address is a file, not a web page.' };
      const html = await r.text();
      return html.trim() ? { html, url } : { problem: 'The page came back empty.' };
    }
    return { problem: 'The site kept redirecting.' };
  } catch (e) {
    if (e instanceof GalleyError) return { problem: NOT_PUBLIC };
    const message = e instanceof Error ? e.message : '';
    if (signal.aborted || /did not answer in time/.test(message)) return { problem: 'The site took too long to answer.' };
    return { problem: /too large/.test(message) ? 'The page is larger than 1 MB.' : 'The site could not be reached.' };
  }
}
const secure = (url: string) => url.replace(/^http:/i, 'https:');
