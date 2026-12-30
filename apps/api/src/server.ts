import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors, jsonSchemaTransform, serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { GalleyError, type Actor } from '@galley/governance';
import { rateKey, resolveActor } from './auth.js';
import { hideTokens } from './crypto.js';
import { passwordRoutes } from './routes/passwords.js';
import type { Deps } from './deps.js';
import { adminRoutes } from './routes/admin.js';
import { aiRoutes } from './routes/ai.js';
import { emailRoutes } from './routes/emails.js';
import { mcpRoutes } from './routes/mcp.js';
import { oauthRoutes } from './routes/oauth.js';
import { peopleRoutes } from './routes/people.js';
import { outlookRoutes } from './routes/outlook.js';
import { scimRoutes } from './routes/scim.js';
import { signatureRoutes } from './routes/signatures.js';
import { ssoRoutes } from './routes/sso.js';
import { v2Routes } from './routes/v2.js';
import { v3Routes } from './routes/v3.js';
import { sandboxAllowed } from './services/sso.js';
import { AssetService, MAX_IMAGE } from './services/assets.js';
import { DocumentService } from './services/documents.js';
import { ExperimentService } from './services/experiments.js';
import { EmployeeService } from './services/employees.js';
import { BannerService } from './services/banners.js';
import { OutlookService } from './services/outlook.js';
import { PresenceService } from './services/presence.js';
import { ReleaseService } from './services/release.js';
import { RenderService } from './services/renders.js';
import { ReviewService } from './services/reviews.js';
import { RolloutService } from './services/rollouts.js';
import { SchedulerService } from './services/scheduler.js';
import { SignatureService } from './services/signatures.js';

export interface Services { d: Deps; actor(req: FastifyRequest): Promise<Actor>; docs: DocumentService; reviews: ReviewService; release: ReleaseService; assets: AssetService; renders: RenderService; employees: EmployeeService; signatures: SignatureService; rollouts: RolloutService; banners: BannerService; outlook: OutlookService; scheduler: SchedulerService; presence: PresenceService; experiments: ExperimentService }
export function services(d: Deps): Services { const reviews = new ReviewService(d), assets = new AssetService(d), signatures = new SignatureService(d, reviews), employees = new EmployeeService(d, assets), rollouts = new RolloutService(d, signatures), docs = new DocumentService(d); return { d, actor: (r) => resolveActor(d, r), docs, experiments: new ExperimentService(d, docs), reviews, release: new ReleaseService(d, reviews), assets, renders: new RenderService(d), employees, signatures, rollouts, banners: new BannerService(d), outlook: new OutlookService(d, signatures, d.outlookKeys), scheduler: new SchedulerService(d, employees, rollouts), presence: new PresenceService() }; }
/** Sign-in, directory, and guest review addresses carry tokens/codes/emails that do not belong in logs. */
export const logged = (r: { method: string; url: string; ip?: string }) => ({ method: r.method, url: hideTokens(r.url.startsWith('/v1/ext-review/') ? '/v1/ext-review/[redacted]' : /^\/(scim|v1\/auth\/sso|v1\/people|v1\/signatures|v1\/relay|v1\/mcp|outlook)(\/|\?|$)/.test(r.url) ? r.url.split('?')[0]! : r.url), remoteAddress: r.ip });
const make = (level: string, trustProxy: boolean) => Fastify({ trustProxy, logger: level === 'silent' ? false : { level, serializers: { req: logged }, redact: ['req.headers.authorization', 'req.headers.cookie'] }, bodyLimit: 2 * 1024 * 1024 }).withTypeProvider<ZodTypeProvider>();
export type App = ReturnType<typeof make>;

export async function buildServer(d: Deps): Promise<{ app: App; s: Services }> {
  const app = make(d.env.LOG_LEVEL, d.env.NODE_ENV === 'production' || process.env.TRUST_PROXY === '1'), s = services(d);
  app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler((e: Error & { statusCode?: number; code?: string }, req, reply) => {
    if (e instanceof GalleyError) return reply.code(e.status).send({ error: { code: e.code, message: e.message, details: e.details ?? null } });
    if (hasZodFastifySchemaValidationErrors(e)) return reply.code(422).send({ error: { code: 'VALIDATION', message: 'Some fields are not valid.', details: e.validation.map((v) => ({ path: v.instancePath, message: v.message })) } });
    if (e.statusCode === 429) return reply.code(429).send({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Wait a moment and try again.', details: null } });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode === 400 ? 422 : e.statusCode).send({ error: { code: 'VALIDATION', message: e.code === 'FST_REQ_FILE_TOO_LARGE' ? 'The file is too large.' : 'The request could not be read.', details: null } });
    req.log.error(e);
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again.', details: null } });
  });
  app.setNotFoundHandler((_q, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'There is nothing at this address.', details: null } }));
  await app.register(cookie); await app.register(formbody);
  await app.register(multipart, { limits: { fileSize: Math.max(MAX_IMAGE, 10 * 1024 * 1024), files: 5 } });
  // Cookies are never accepted cross-origin. Figma plugins send origin "null" and use bearer tokens.
  await app.register(cors, { origin: [new URL(d.env.WEB_URL).origin, 'null', ...(sandboxAllowed(d.env) ? [new URL(d.env.SANDBOX_URL).origin] : [])], credentials: false, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['authorization', 'content-type'] });
  // The web app and the MCP server call from one address each, so signed-in traffic is counted per person or token instead.
  await app.register(rateLimit, { global: true, max: (_r, key) => (key.startsWith('who:') ? 2400 : key.startsWith('scim:') ? 1800 : 3000), timeWindow: '1 minute', enableDraftSpec: true, keyGenerator: (r) => rateKey(d, r) });
  await app.register(swagger, { openapi: { openapi: '3.1.0', info: { title: 'Galley API', version: '1.0.0', description: 'Governed creation for email and landing pages. Connections create drafts only: review, approval and deployment need a signed-in person.' }, servers: [{ url: d.env.API_URL }], components: { securitySchemes: { oauth: { type: 'http', scheme: 'bearer' } } }, security: [{ oauth: [] }] }, transform: jsonSchemaTransform });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  app.get('/health', { schema: { tags: ['Status'], summary: 'Health check' } }, async () => { await d.db.execute('select 1'); return { ok: true }; });
  oauthRoutes(app, d); emailRoutes(app, s); adminRoutes(app, s); aiRoutes(app, s); peopleRoutes(app, s); signatureRoutes(app, s); outlookRoutes(app, s); ssoRoutes(app, s); passwordRoutes(app, s); mcpRoutes(app, s); v2Routes(app, s); v3Routes(app, s); await scimRoutes(app, s);
  return { app, s };
}
