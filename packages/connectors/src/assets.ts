import { Client, bearer, seg } from './http.js';
import type { AssetConnector, ConnectionConfig } from './types.js';

interface Siren { class?: string[]; properties?: Record<string, any>; entities?: Siren[]; links?: { rel: string[]; href: string }[] }
const PICTURE = /\.(png|jpe?g|gif)$/i;

/** Adobe Experience Manager, through the Assets HTTP API (Siren documents under /api/assets). */
export function aem(cfg: ConnectionConfig): AssetConnector {
  const root = String(cfg.settings.rootFolder ?? '').replace(/^\/+|\/+$/g, '');
  const clean = (c: Client, path: string) => {
    const parts = path.split('/').filter(Boolean);
    if (parts.some((x) => x === '.' || x === '..')) throw c.error(0, 'CONFIG', 'That folder path is not valid.');
    if (root && parts.join('/') !== root && !parts.join('/').startsWith(`${root}/`)) return [...root.split('/'), ...parts];
    return parts;
  };
  const get = async (c: Client, url: string) => {
    // Links come from the server's answer, so the token must not follow them to another host.
    if (new URL(url).origin !== new URL(cfg.baseUrl).origin) throw c.error(0, 'CONFIG', 'Experience Manager linked to a different host.');
    const r = await c.request({ method: 'GET', url, headers: bearer(cfg.credentials.accessToken ?? '') });
    if (r.status !== 200) throw c.error(r.status, undefined, r.status === 404 ? 'That folder or picture is not in Experience Manager.' : `Experience Manager: ${r.json?.properties?.['status.message'] ?? `HTTP ${r.status}`}`);
    return r;
  };
  const address = (c: Client, parts: string[]) => c.base(`/api/assets${parts.map((x) => `/${seg(x)}`).join('')}.json`);
  const link = (e: Siren, rel: string) => e.links?.find((l) => l.rel.includes(rel))?.href;
  const title = (e: Siren) => { const t = e.properties?.['dc:title'] ?? e.properties?.metadata?.['dc:title'] ?? e.properties?.title; return String((Array.isArray(t) ? t[0] : t) ?? e.properties?.name ?? ''); };
  return {
    provider: 'aem',
    async browse(path) {
      const c = new Client(cfg), more = path.startsWith('next:'), url = more ? new URL(path.slice(5), cfg.baseUrl).href : address(c, clean(c, path));
      if (more && !new URL(url).pathname.startsWith(`${new URL(cfg.baseUrl).pathname.replace(/\/$/, '')}/api/assets`)) throw c.error(0, 'CONFIG', 'That folder path is not valid.');
      const doc = (await get(c, url)).json as Siren | undefined;
      if (!doc) throw c.error(200, undefined, 'Experience Manager did not answer with a folder. Check the address.');
      const here = more ? decodeURIComponent(new URL(url).pathname).replace(/^.*?\/api\/assets\/?/, '').replace(/\.json$/, '') : clean(c, path).join('/'), at = (n: string) => [here, n].filter(Boolean).join('/'), list = (doc.entities ?? []).filter((e) => e.properties?.name), next = link(doc, 'next');
      return {
        path: here,
        folders: list.filter((e) => e.class?.includes('assets/folder')).map((e) => ({ name: title(e), path: at(e.properties!.name) })),
        images: list.filter((e) => e.class?.includes('assets/asset') && PICTURE.test(e.properties!.name)).map((e) => ({ name: String(e.properties!.name), path: at(e.properties!.name), title: title(e) })),
        ...(next ? { next: `next:${new URL(next, url).href}` } : {}),
      };
    },
    async fetch(path) {
      const c = new Client(cfg), url = address(c, clean(c, path)), doc = (await get(c, url)).json as Siren | undefined, file = doc && link(doc, 'content');
      if (!doc?.class?.includes('assets/asset') || !file) throw c.error(200, undefined, 'That is not a picture in Experience Manager.');
      return { name: String(doc.properties?.name ?? path.split('/').pop()), title: title(doc), body: (await get(c, new URL(file, url).href)).body };
    },
  };
}
