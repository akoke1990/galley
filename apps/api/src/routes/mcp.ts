import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { mcp, workConnector } from '@galley/connectors';
import { GalleyError, authorize, type Actor } from '@galley/governance';
import { t } from '../db/index.js';
import { MCP, MCP_COOKIE, MCP_MINUTES, McpService, mcpRedirect, sandboxMcp } from '../services/mcp.js';
import { loadConnection, toConfig, upstream } from '../services/release.js';
import type { App, Services } from '../server.js';

const Id = z.object({ id: z.string().max(100) }), Secret = z.string().trim().min(1).max(8000), Name = z.string().min(1).max(128);
const Client = z.object({ client_id: z.string().trim().min(1).max(1000), client_secret: Secret.optional() }).strict().transform((c): mcp.McpClient => ({ client_id: c.client_id, ...(c.client_secret ? { client_secret: c.client_secret } : {}) }));
const Path = z.array(z.string().max(200)).min(1).max(8).nullable().default(null);
const Mapping = z.object({ tool: Name, id_argument: Name, fixed: z.record(Name, z.union([z.string().max(2000), z.number(), z.boolean()])).default({}), text: Path, title: Path, link: Path });
const mapping = (b: Omit<z.infer<typeof Mapping>, 'tool'>): mcp.BriefMapping => ({ id: b.id_argument, fixed: b.fixed, text: b.text, title: b.title, link: b.link });

/** Tool servers: other products that offer tools over MCP. Galley is the client here. apps/mcp is the other direction. */
export function mcpRoutes(app: App, s: Services) {
  const { d } = s, { db, env } = d, hub = new McpService(d), web = new URL(env.WEB_URL).origin, tags = ['Tool servers'], cookie = { path: '/api/v1/mcp', httpOnly: true, sameSite: 'lax' as const, secure: env.WEB_URL.startsWith('https:') };
  const admin = async (req: Parameters<typeof s.actor>[0]) => { const a = await s.actor(req); authorize(a, 'settings.manage'); return a; };
  const list = async (a: Actor) => {
    const rows = await db.select().from(t.connections).where(and(eq(t.connections.tenantId, a.tenantId), eq(t.connections.provider, MCP), isNull(t.connections.disconnectedAt))).orderBy(asc(t.connections.name));
    return Promise.all(rows.map(async (c) => { const tools = await hub.tools(c.id), n = (x: string) => tools.filter((r) => r.state === x).length; return { id: c.id, name: c.name, url: c.baseUrl, sandbox: c.sandbox, library_ids: c.libraryIds, ...hub.describe(c), tools: { on: n('on'), changed: n('changed'), total: tools.length - n('gone') }, jobs: (await hub.job(c.id)) ? ['brief'] : [] }; }));
  };
  app.get('/v1/mcp/servers', { schema: { tags, summary: 'List tool servers' } }, async (req) => ({ data: await list(await admin(req)) }));
  app.get('/v1/mcp/known', { schema: { tags, summary: 'Tool servers to pick from, and the redirect address to register with them' } }, async (req) => { await admin(req); const box = sandboxMcp(env); return { data: { servers: [...mcp.KNOWN_MCP.map((k) => ({ ...k, sandbox: false })), ...(box ? [{ ...box, sandbox: true }] : [])], redirect_uri: mcpRedirect(env) } }; });
  app.post('/v1/mcp/servers', { schema: { tags, summary: 'Add a tool server', body: z.object({ name: z.string().trim().min(1).max(100), url: z.url({ protocol: /^https?$/ }).max(500), library_ids: z.array(z.string()).max(200).default([]), sign_in: z.enum(['oauth', 'token']).default('oauth'), token: Secret.optional(), client: Client.optional() }).strict() } }, async (req, reply) => {
    const a = await admin(req), b = req.body, c = await hub.add(a, { name: b.name, url: b.url, libraryIds: b.library_ids, how: b.sign_in, token: b.token, client: b.client });
    return reply.code(201).send({ data: { id: c.id, name: c.name, sandbox: c.sandbox } });
  });
  const detail = async (a: Actor, id: string) => {
    const c = await hub.load(db, a.tenantId, id), rows = await hub.tools(id), job = await hub.job(id), people = new Map((await db.select({ id: t.users.id, name: t.users.name }).from(t.users).where(eq(t.users.tenantId, a.tenantId))).map((u) => [u.id, u.name]));
    return {
      id: c.id, name: c.name, url: c.baseUrl, sandbox: c.sandbox, library_ids: c.libraryIds, ...hub.describe(c), redirect_uri: mcpRedirect(env), job,
      job_problem: job ? ((r) => (r?.state !== 'on' ? 'off' : mcp.mappingProblem(r.def, { id: job.id, fixed: job.fixed })))(rows.find((r) => r.name === job.tool)) : null,
      tools: rows.map((r) => ({ name: r.name, title: r.def.title ?? null, description: mcp.cleanText(r.def.description), state: r.state, fingerprint: r.fingerprint, says_read_only: r.def.annotations?.readOnlyHint === true, arguments: mcp.simpleArguments(r.def), other_required: mcp.requires(r.def).filter((n) => !mcp.simpleArguments(r.def).some((x) => x.name === n)), schema: r.def.inputSchema, was: r.state === 'changed' && r.approved ? { description: mcp.cleanText(r.approved.description), schema: r.approved.inputSchema, title: r.approved.title ?? null } : null, allowed_by: r.approvedBy ? (people.get(r.approvedBy) ?? null) : null, seen_at: r.seenAt })),
    };
  };
  app.get('/v1/mcp/servers/:id', { schema: { tags, summary: 'Read a tool server and its tools', params: Id } }, async (req) => ({ data: await detail(await admin(req), req.params.id) }));
  app.put('/v1/mcp/servers/:id/client', { schema: { tags, summary: 'Set a client ID by hand, for services that do not register apps by themselves', params: Id, body: Client } }, async (req) => { const a = await admin(req); await hub.setClient(a, req.params.id, req.body); return { data: await detail(a, req.params.id) }; });
  app.put('/v1/mcp/servers/:id/token', { schema: { tags, summary: 'Replace the access token', params: Id, body: z.object({ token: Secret }).strict() } }, async (req) => { const a = await admin(req); await hub.setToken(a, req.params.id, req.body.token); return { data: await detail(a, req.params.id) }; });

  // ---------- Sign-in ----------
  app.post('/v1/mcp/servers/:id/sign-in', { schema: { tags, summary: 'Start sign-in', description: 'Returns the address to open in the same browser.', params: Id } }, async (req, reply) => { const a = await admin(req), r = await hub.start(a, req.params.id); return reply.header('cache-control', 'no-store').setCookie(MCP_COOKIE, r.browser, { ...cookie, maxAge: MCP_MINUTES * 60 }).send({ data: { url: r.url } }); });
  const One = z.string().max(4000).optional().catch(undefined);
  app.get('/v1/mcp/callback', { schema: { tags, summary: 'Finish sign-in', description: 'The redirect address to register with the service, through the web app’s address.', querystring: z.object({ state: One, code: One, iss: One, error: One }) } }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').clearCookie(MCP_COOKIE, cookie);
    const a = await admin(req).catch(() => null); if (!a || a.via !== 'session') return reply.redirect(`${web}/login`);
    const r = await hub.finish(a, req.query, req.cookies[MCP_COOKIE]); if (r.why) req.log.warn({ why: r.why }, 'tool server sign-in refused');
    return reply.redirect(`${web}/admin/settings${r.id ? `/servers/${encodeURIComponent(r.id)}` : ''}?signin=${r.result}`);
  });

  // ---------- Tools and jobs ----------
  app.post('/v1/mcp/servers/:id/tools/refresh', { schema: { tags, summary: 'Ask the server which tools it offers', params: Id } }, async (req) => { const a = await admin(req), r = await hub.refreshTools(a, req.params.id); return { data: { ...(await detail(a, req.params.id)), skipped: r.skipped } }; });
  app.put('/v1/mcp/servers/:id/tools', { schema: { tags, summary: 'Allow one tool, or turn it off', params: Id, body: z.object({ name: Name, allow: z.boolean(), fingerprint: z.string().length(64) }).strict() } }, async (req) => { const a = await admin(req), b = req.body; await hub.setTool(a, req.params.id, { name: b.name, to: b.allow ? 'on' : 'off', fingerprint: b.fingerprint }); return { data: await detail(a, req.params.id) }; });
  app.put('/v1/mcp/servers/:id/jobs/brief', { schema: { tags, summary: 'Use a tool to get briefs', params: Id, body: Mapping.strict() } }, async (req) => { const a = await admin(req); await hub.saveJob(a, req.params.id, req.body.tool, mapping(req.body)); return { data: await detail(a, req.params.id) }; });
  app.post('/v1/mcp/servers/:id/jobs/brief/try', { schema: { tags, summary: 'Try a setup with a real task, without saving it', params: Id, body: Mapping.extend({ task_id: z.string().trim().min(1).max(500) }).strict() } }, async (req) => { const a = await admin(req), b = req.body; return { data: await hub.tryJob(a, req.params.id, b.tool, mapping(b), b.task_id) }; });
  app.delete('/v1/mcp/servers/:id/jobs/brief', { schema: { tags, summary: 'Stop using this server for briefs', params: Id } }, async (req) => { const a = await admin(req); await hub.clearJob(a, req.params.id); return { data: await detail(a, req.params.id) }; });

  // ---------- Briefs ----------
  const brief = async (a: Actor, connection: string, task: string) => {
    authorize(a, 'email.edit', 'emails:write'); const c = await loadConnection(db, a.tenantId, connection);
    if (c.libraryIds.length && a.libraryIds.length && !c.libraryIds.some((l) => a.libraryIds.includes(l))) throw new GalleyError('NOT_FOUND', 'Connection not found.');
    if (c.provider === MCP) return hub.getBrief(a, c, task);
    try { return await workConnector(toConfig(c, env.SECRET_KEY)).getBrief(task); } catch (e) { throw upstream(e); }
  };
  app.post('/v1/briefs', { schema: { tags: ['AI drafting'], summary: 'Get a brief from a work tool', body: z.object({ connection_id: z.string().max(100), task_id: z.string().trim().min(1).max(500) }).strict() } }, async (req) => ({ data: await brief(await s.actor(req), req.body.connection_id, req.body.task_id) }));
  app.get('/v1/briefs/:connection/:task', { schema: { tags: ['AI drafting'], summary: 'Read a brief from a work tool', params: z.object({ connection: z.string(), task: z.string().max(100) }) } }, async (req) => {
    const a = await s.actor(req);
    // A link on another site can make a signed-in browser send a GET, and that must not be able to call a tool.
    if (a.via === 'session' && (await loadConnection(db, a.tenantId, req.params.connection)).provider === MCP) throw new GalleyError('VALIDATION', 'Use POST /v1/briefs for a tool server.');
    return { data: await brief(a, req.params.connection, req.params.task) };
  });
}
