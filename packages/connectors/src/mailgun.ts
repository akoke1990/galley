import { sha256 } from '@galley/ast';
import type { Package } from '@galley/compiler';
import { Client, seg, tally, type Req } from './http.js';
import type { ConnectionConfig, EmailConnector } from './types.js';

const VERSIONS = 40;
/** Form fields travel with CRLF line ends, so those do not count as a change. */
const same = (v: unknown) => String(v ?? '').replace(/\r\n?/g, '\n').trim();
const slug = (s: string) => s.normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(-120).replace(/^-+/, '') || 'galley';
/** The same content always gets the same tag, so a repeat can be recognized. */
const tagOf = (p: Package) => `galley-${sha256(JSON.stringify([p.html, p.subject])).slice(0, 12)}`;
const NOTES = ['Mailgun templates hold no plain-text version. When sending, add t:text=yes so Mailgun makes one from the HTML.'];

const ACTIVE = 'The first version is active in Mailgun at once, so anything that sends this template uses it. Galley sends nothing.', LATER = 'A new template’s first version is active in Mailgun at once. Later versions wait until you make them active. Galley sends nothing.';

/**
 * Stores a template, or a new version of one, in a Mailgun domain. It calls the template addresses only and never sends.
 * A template's first version is live at once, because Mailgun always makes it so. A later one waits for a person to make it active.
 */
export function mailgun(cfg: ConnectionConfig): EmailConnector {
  const domain = String(cfg.settings.domain ?? '').trim(), root = `/v3/${seg(domain)}/templates`;
  const call = async (c: Client, r: Omit<Req, 'url'> & { path: string }) => {
    const x = await c.request({ ...r, url: c.base(r.path), headers: { Authorization: `Basic ${Buffer.from(`api:${cfg.credentials.apiKey ?? ''}`).toString('base64')}` } });
    if (x.status === 401) throw c.error(401, undefined, 'Mailgun sign-in failed. Check the API key, and that the region is the one your account uses.');
    if ((x.status < 200 || x.status > 299) && x.status !== 409) throw c.error(x.status, undefined, `Mailgun: ${x.json?.message ?? `HTTP ${x.status}`}`);
    return x;
  };
  const headers = (p: Package) => JSON.stringify({ Subject: p.subject, ...(cfg.settings.from ? { From: String(cfg.settings.from) } : {}), ...(cfg.settings.replyTo ? { 'Reply-To': String(cfg.settings.replyTo) } : {}) });
  const form = (x: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(x)) f.set(k, v); return f; };
  /** Adds a version, unless this exact content is already there. */
  const addVersion = async (c: Client, id: string, p: Package) => {
    const tag = tagOf(p), at = `${root}/${seg(id)}/versions`, list = (await call(c, { method: 'GET', path: `${at}?limit=100` })).json?.template?.versions as { tag: string; active?: boolean }[] | undefined ?? [];
    let have = list.find((v) => v.tag === tag);
    if (!have) {
      if (list.length >= VERSIONS) throw c.error(0, 'TOO_MANY_VERSIONS', `“${id}” already has ${list.length} versions, and Mailgun allows ${VERSIONS}. Delete old versions in Mailgun, then deploy again.`);
      const r = await call(c, { method: 'POST', path: at, multipart: form({ template: p.html, tag, comment: 'From Galley', headers: headers(p) }) });
      if (r.status === 409) have = { tag };
    }
    if (have) {
      const now = (await call(c, { method: 'GET', path: `${at}/${seg(tag)}` })).json?.template?.version;
      if (same(now?.template) !== same(p.html)) throw c.error(409, 'VERSION_EDITED', `Version ${tag} of “${id}” was changed in Mailgun, so Galley did not replace it.`);
      if (now.active) return [];
    }
    return [`Version ${tag} is saved but not live. Make it active in Mailgun when you are ready.`];
  };
  return {
    provider: 'mailgun',
    async preflight() { await call(new Client(cfg), { method: 'GET', path: `${root}?limit=1` }); return { missing: [], notes: [LATER, ...NOTES] }; },
    async deploy({ name, package: p, externalId }) {
      const c = new Client(cfg);
      if (externalId) return { externalId, status: 'updated', notes: [...(await addVersion(c, externalId, p)), ...NOTES], requests: c.log };
      const id = slug(name), r = await call(c, { method: 'POST', path: root, multipart: form({ name: id, description: `${name} (from Galley)`.slice(0, 250), createdBy: 'Galley', template: p.html, tag: tagOf(p), comment: 'From Galley', headers: headers(p) }) });
      // The name holds the campaign's own ID, so a template that is already there came from an earlier try.
      if (r.status === 409) return { externalId: id, status: 'updated', notes: [...(await addVersion(c, id, p)), ...NOTES], requests: c.log };
      return { externalId: String(r.json?.template?.name ?? id), status: 'created', notes: [ACTIVE, ...NOTES], requests: c.log };
    },
    async read(id) {
      // A new version is not live yet, so this reads the newest one rather than the active one.
      const c = new Client(cfg), at = `${root}/${seg(id)}/versions`, all = ((await call(c, { method: 'GET', path: `${at}?limit=100` })).json?.template?.versions ?? []) as { tag: string; createdAt?: string }[];
      const newest = all.reduce<{ tag: string; createdAt?: string } | undefined>((a, b) => (!a || Date.parse(b.createdAt ?? '') >= Date.parse(a.createdAt ?? '') ? b : a), undefined); if (!newest) throw c.error(404, undefined, 'Mailgun: this template has no versions.');
      const v = (await call(c, { method: 'GET', path: `${at}/${seg(newest.tag)}` })).json?.template?.version, h = typeof v?.headers === 'string' ? (JSON.parse(v.headers) as Record<string, string>) : v?.headers;
      return { name: id, html: String(v?.template ?? '').replace(/\r\n/g, '\n'), ...(h?.Subject ? { subject: String(h.Subject) } : {}) };
    },
    /** Takes the tag on the messages. Mailgun counts each recipient of a message once. */
    pullMetrics: (ids) => Promise.all(ids.map(async (id) => {
      const c = new Client(cfg), is = (attribute: string, value: string) => ({ attribute, comparator: '=', values: [{ value }] });
      const names = { sent: 'accepted_count', opens: 'unique_opened_count', clicks: 'unique_clicked_count', unsubscribes: 'unsubscribed_count', bounces: 'bounced_count' };
      const r = await call(c, { method: 'POST', path: '/v1/analytics/metrics', json: { duration: '90d', dimensions: ['tag'], metrics: Object.values(names), filter: { AND: [is('domain', domain), is('tag', id)] } } });
      const rows = ((r.json?.items ?? []) as { dimensions?: { dimension: string; value: string }[]; metrics: Record<string, unknown> }[]).filter((x) => x.dimensions?.some((d) => d.dimension === 'tag' && d.value.toLowerCase() === id.toLowerCase()));
      if (!rows.length) throw c.error(404, 'NO_RESULTS', `Mailgun has no messages tagged “${id}” from the last 90 days.`);
      return tally(c, 'Mailgun', rows.map((x) => x.metrics), names);
    })),
  };
}
