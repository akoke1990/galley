import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { signInLibrary } from '../services/outlook-script.js';
import type { App, Services } from '../server.js';

const SIZES = ['16', '32', '64', '80', '128'] as const;
/** Everything the Outlook add-in loads. Microsoft requires it all to come from one https origin, so the API serves it. */
export function outlookRoutes(app: App, s: Services) {
  const Key = z.object({ key: z.guid() }), o = s.outlook, tags = ['Signatures: Outlook'], hide = { hide: true } as const, config = { rateLimit: { max: 600, timeWindow: '1 minute' } };
  // Ready before the first message anyone writes. If it cannot be made, the older sign-in still works, so starting goes on.
  void signInLibrary().catch((e: unknown) => app.log.error(e, 'The Outlook sign-in library could not be prepared'));
  const icons = Object.fromEntries(SIZES.map((n) => [n, readFileSync(fileURLToPath(new URL(`../../outlook/icon-${n}.png`, import.meta.url)))]));
  app.get('/.well-known/microsoft-officeaddins-allowed.json', { schema: hide }, async () => ({ allowed: await o.allowed() }));
  app.get('/outlook/:key/run.js', { config, schema: { ...hide, params: Key } }, async (q, r) => r.header('cache-control', 'public, max-age=300').type('text/javascript; charset=utf-8').send(await o.script(q.params.key)));
  app.get('/outlook/:key/run.html', { config, schema: { ...hide, params: Key } }, async (q, r) => r.header('cache-control', 'public, max-age=300').type('text/html; charset=utf-8').send(await o.page(q.params.key)));
  for (const n of SIZES) app.get(`/outlook/icon-${n}.png`, { schema: hide }, async (_q, r) => r.header('cache-control', 'public, max-age=86400').type('image/png').send(icons[n]));
  app.get('/outlook/:key/signature', { config, schema: { params: Key, tags, summary: 'The signature of the person signed in to Outlook', description: 'Takes a Microsoft Entra token for this company’s add-in. Returns 204 when no signature is offered to that person. `internal` is present only when the approved design leaves something out for colleagues.', querystring: z.object({ with: z.string().max(100).optional(), mode: z.enum(['full', 'compact']).optional(), from: z.string().max(254).optional() }) } }, async (req, r) => {
    const { mode, from } = req.query, x = await o.signatureFor(req.params.key, (req.headers.authorization ?? '').replace(/^Bearer /i, ''), { client: req.query.with, reply: mode === 'compact', from });
    r.header('cache-control', 'no-store'); return x ? r.send(x) : r.code(204).send();
  });
  app.get('/v1/signatures/outlook/manifest', { schema: { tags, summary: 'Download the add-in file for Microsoft 365' } }, async (req, r) => { const xml = await o.manifest(await s.actor(req)); return r.header('content-disposition', 'attachment; filename="company-signature.xml"').type('application/xml; charset=utf-8').send(xml); });
}
