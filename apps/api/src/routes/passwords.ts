import { z } from 'zod';
import { GalleyError, authorize } from '@galley/governance';
import { COOKIE, rateKey } from '../auth.js';
import { changePassword, linkFor, openLink, useLink } from '../services/passwords.js';
import type { App, Services } from '../server.js';

const Password = z.string().min(12, 'Use at least 12 characters.').max(200), Token = z.string().min(20).max(200);
export function passwordRoutes(app: App, s: Services) {
  const { d } = s, { db, env } = d, web = new URL(env.WEB_URL).origin, tags = ['Session'], open = { rateLimit: { max: 30, timeWindow: '1 minute' } };
  const here = (origin: string | undefined) => { if (origin && origin !== web) throw new GalleyError('UNAUTHENTICATED', 'This request did not come from Galley.'); };
  app.post('/v1/me/password', { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: async (r) => `password:${await rateKey(d, r)}` } }, schema: { tags, summary: 'Change your password', description: 'Signs you out everywhere else.', body: z.object({ current: z.string().min(1).max(200), password: Password }).strict() } }, async (req) => { const a = await s.actor(req); await changePassword(db, a, req.cookies[COOKIE] ?? '', req.body.current, req.body.password); return { ok: true }; });
  app.post('/v1/users/:id/password-link', { schema: { tags: ['People and libraries'], summary: 'Make a link for setting a new password', description: 'Shown once, works once, for 24 hours. A new link ends the earlier one. Galley does not send it.', params: z.object({ id: z.string() }) } }, async (req, reply) => { const a = await s.actor(req); authorize(a, 'user.manage'); return reply.header('cache-control', 'no-store').send({ data: await linkFor(db, env, a, req.params.id) }); });
  app.post('/v1/auth/password-link', { config: open, schema: { tags, summary: 'Who a password link is for', body: z.object({ token: Token }).strict() } }, async (req, reply) => { here(req.headers.origin); const x = await openLink(db, req.body.token); return reply.header('cache-control', 'no-store').send({ data: { email: x.u.email, name: x.u.name, company: x.company } }); });
  app.post('/v1/auth/password-link/use', { config: open, schema: { tags, summary: 'Set a new password with a link', description: 'Signs the person out everywhere and disconnects their assistants.', body: z.object({ token: Token, password: Password }).strict() } }, async (req) => { here(req.headers.origin); await useLink(db, req.body.token, req.body.password); return { ok: true }; });
}
