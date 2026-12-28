import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { App, Services } from '../server.js';

const SIZES = ['16', '32', '64', '80', '128'] as const;
/** Everything the Outlook add-in loads. Microsoft requires it all to come from one https origin, so the API serves it. */
export function outlookRoutes(app: App, s: Services) {
  const { env } = s.d, o = s.outlook, tags = ['Signatures: Outlook'], hide = { hide: true } as const, config = { rateLimit: { max: 600, timeWindow: '1 minute' } };
  const icons = Object.fromEntries(SIZES.map((n) => [n, readFileSync(fileURLToPath(new URL(`../../outlook/icon-${n}.png`, import.meta.url)))]));
  app.get('/.well-known/microsoft-officeaddins-allowed.json', { schema: hide }, async () => ({ allowed: [`${env.API_URL}/outlook/run.js`] }));
  app.get('/outlook/run.js', { schema: hide }, async (_q, r) => r.header('cache-control', 'public, max-age=300').type('text/javascript; charset=utf-8').send(o.script()));
  app.get('/outlook/run.html', { schema: hide }, async (_q, r) => r.header('cache-control', 'public, max-age=300').type('text/html; charset=utf-8').send(o.page()));
  for (const n of SIZES) app.get(`/outlook/icon-${n}.png`, { schema: hide }, async (_q, r) => r.header('cache-control', 'public, max-age=86400').type('image/png').send(icons[n]));
  app.get('/outlook/signature', { config, schema: { tags, summary: 'The signature of the person signed in to Outlook', description: 'Takes a Microsoft Entra token for this company’s add-in. Returns 204 when there is no released signature for that person.' } }, async (req, r) => { const x = await o.signatureFor((req.headers.authorization ?? '').replace(/^Bearer /i, '')); r.header('cache-control', 'no-store'); return x ? r.send(x) : r.code(204).send(); });
  app.get('/v1/signatures/outlook/manifest', { schema: { tags, summary: 'Download the add-in file for Microsoft 365' } }, async (req, r) => { const xml = await o.manifest(await s.actor(req)); return r.header('content-disposition', 'attachment; filename="company-signature.xml"').type('application/xml; charset=utf-8').send(xml); });
  app.put('/v1/signatures/:id/outlook', { schema: { tags, summary: 'Use the approved version in Outlook, or stop', params: z.object({ id: z.string() }), body: z.object({ on: z.boolean() }).strict() } }, async (req) => { await s.signatures.setOutlook(await s.actor(req), req.params.id, req.body.on); return { ok: true }; });
}
