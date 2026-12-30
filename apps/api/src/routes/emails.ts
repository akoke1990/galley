import { TransactionRollbackError, and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { Channel, ElementPatch } from '@galley/ast';
import { GalleyError, QA_RULES, authorize, moduleLifecycleIssues, type Actor } from '@galley/governance';
import { readBrief, writeCopy, MAX_BRIEF_CHARS, type DraftResult } from '@galley/ai';
import { t } from '../db/index.js';
import { audit } from '../services/audit.js';
import { ClientOp, renderOptions, type EmailRow } from '../services/documents.js';
import { currentReview, redrawn } from '../services/reviews.js';
import { llmConfig, modelErrors as run } from '../services/settings.js';
import { loadLibrary } from '../services/library.js';
import type { App, Services } from '../server.js';
import { compileVariants, variantsOf } from '@galley/compiler';

const Id = z.object({ id: z.string() }), tags = ['Emails and pages'];
const Settings = z.object({ title: z.string().max(255), subject: z.string().max(255), preheader: z.string().max(255) }).partial().strict();

export function emailRoutes(app: App, s: Services) {
  const { d, docs, reviews, release } = s, web = d.env.WEB_URL;
  const brief = (r: EmailRow) => ({ id: r.id, name: r.name, channel: r.channel, lang: r.lang, status: r.status, library_id: r.libraryId, save_version: r.saveVersion, content_hash: r.contentHash, tags: r.tags, source_id: r.sourceId, edit_url: `${web}/${r.channel === 'signature' ? 'signatures' : 'emails'}/${r.id}`, updated_at: r.updatedAt });
  const write = (r: { email: EmailRow; applied: string[]; declined: unknown[] }) => ({ data: { email: { ...brief(r.email), doc: r.email.doc }, applied: r.applied, declined: r.declined } });

  app.get('/v1/emails', { schema: { tags, summary: 'List emails and pages', querystring: z.object({ q: z.string().optional(), status: z.enum(['draft', 'in_review', 'approved', 'deployed']).optional(), library_id: z.string().optional(), channel: Channel.optional(), language: z.string().optional(), tag: z.string().optional(), source_id: z.string().optional(), archived: z.enum(['0', '1']).optional(), page: z.coerce.number().int().min(1).default(1), page_size: z.coerce.number().int().min(1).max(100).default(30) }) } }, async (req) => {
    const q = req.query, r = await docs.list(await s.actor(req), { q: q.q, status: q.status, libraryId: q.library_id, channel: q.channel, lang: q.language, tag: q.tag, sourceId: q.source_id, archived: q.archived === '1', page: q.page, pageSize: q.page_size });
    return { data: r.rows.map((x) => ({ ...brief(x as unknown as EmailRow), library: x.libraryName, author: x.author, created_via: x.createdVia })), meta: { total: r.total, page: q.page, page_size: q.page_size } };
  });
  app.post('/v1/emails', { schema: { tags, summary: 'Create a draft, optionally with content', description: 'Start from exactly one of `template_id`, `copy_of` or `modules`. Content is addressed by position against the source. Declined items are listed and the rest is applied.', body: z.object({ name: z.string().min(1).max(255), library_id: z.string().optional(), template_id: z.string().optional(), copy_of: z.string().optional(), modules: z.array(z.string()).max(60).optional(), channel: Channel.optional(), language: z.string().optional(), tags: z.array(z.string()).optional(), project: z.string().optional(), settings: Settings.optional(), tracking: z.record(z.string(), z.string()).optional(), variation: z.string().optional(), content: z.array(z.object({ position: z.number().int().min(1), elements: z.array(z.object({ position: z.number().int().min(1), patch: ElementPatch })) })).optional() }).strict() } }, async (req, reply) => {
    const b = req.body;
    return reply.code(201).send(write(await docs.build(await s.actor(req), { name: b.name, libraryId: b.library_id, templateId: b.template_id, copyOf: b.copy_of, moduleKeys: b.modules, channel: b.channel, lang: b.language, tags: b.tags, project: b.project, settings: b.settings, tracking: b.tracking, variation: b.variation, content: b.content })));
  });
  app.get('/v1/emails/:id', { schema: { tags, summary: 'Read an email or page', params: Id } }, async (req) => {
    const actor = await s.actor(req), { row, ctx } = await docs.read(actor, req.params.id), review = await currentReview(d.db, row.id);
    const [qa] = await d.db.select().from(t.qaReports).where(eq(t.qaReports.emailId, row.id)).orderBy(desc(t.qaReports.createdAt)).limit(1);
    return { data: { ...brief(row), doc: row.doc, project: row.project, brief: row.brief, library: { id: ctx.row.id, key: ctx.row.key, name: ctx.row.name }, tracking: ctx.library.tracking, variants: variantsOf(row.doc), review: review && { ...review, redrawn: redrawn(row, ctx, review, d.env.API_URL) }, qa: qa ? { ...qa.report, stale: qa.contentHash !== row.contentHash } : null, module_updates: moduleLifecycleIssues(row.doc, ctx) } };
  });
  app.patch('/v1/emails/:id/content', { schema: { tags, summary: 'Edit content', description: 'Applies operations in order. Returns 200 when anything was applied, with refused parts under `declined`. Returns 403 with `GUARDRAIL_VIOLATION` or `LOCKED_CONTENT` when nothing could be applied, and 409 when `save_version` is stale.', params: Id, body: z.object({ save_version: z.number().int().optional(), ops: z.array(ClientOp).min(1).max(200), reason: z.string().max(300).optional(), proposal: z.string().max(20_000).optional().describe('The `proposal` value from an AI endpoint, when these operations are the ones you accept from it') }).strict() } }, async (req) => write(await docs.write(await s.actor(req), req.params.id, { ops: req.body.ops, saveVersion: req.body.save_version, reason: req.body.reason, proposal: req.body.proposal })));
  app.patch('/v1/emails/:id', { schema: { tags, summary: 'Rename, tag or archive', params: Id, body: z.object({ name: z.string().min(1).max(255), tags: z.array(z.string()), project: z.string().nullable(), archived: z.boolean() }).partial().strict() } }, async (req) => {
    const actor = await s.actor(req); authorize(actor, 'email.edit', 'emails:write');
    const { row, ctx } = await docs.read({ ...actor, scopes: [...actor.scopes, 'emails:read'] }, req.params.id), bad = req.body.tags?.find((x) => !ctx.library.tags.includes(x));
    if (bad) throw new GalleyError('VALIDATION', `Tag "${bad}" is not set up in this library.`, { tags: ctx.library.tags });
    if (!Object.keys(req.body).length) return { data: brief(row) };
    return d.db.transaction(async (tx) => { const [e] = await tx.update(t.emails).set({ ...req.body, updatedAt: new Date() }).where(eq(t.emails.id, row.id)).returning(); await audit(tx, actor, 'email.updated', { type: 'email', id: row.id }, req.body); return { data: brief(e!) }; });
  });
  app.get('/v1/emails/:id/versions', { schema: { tags, summary: 'List saved versions', params: Id } }, async (req) => {
    const { row } = await docs.read(await s.actor(req), req.params.id);
    return { data: await d.db.select({ version: t.emailVersions.saveVersion, label: t.emailVersions.label, by: t.users.name, at: t.emailVersions.createdAt, contentHash: t.emailVersions.contentHash }).from(t.emailVersions).leftJoin(t.users, eq(t.users.id, t.emailVersions.createdBy)).where(eq(t.emailVersions.emailId, row.id)).orderBy(desc(t.emailVersions.saveVersion)).limit(200) };
  });
  app.post('/v1/emails/:id/restore', { schema: { tags, summary: 'Restore a saved version as a new version', params: Id, body: z.object({ version: z.number().int(), save_version: z.number().int() }) } }, async (req) => write({ email: await docs.restore(await s.actor(req), req.params.id, req.body.version, req.body.save_version), applied: ['restored'], declined: [] }));

  // ---------- Rendering and checks ----------
  app.get('/v1/emails/:id/html', { schema: { tags, summary: 'Preview HTML for one audience', params: Id, querystring: z.object({ variant: z.string().optional(), annotate: z.enum(['0', '1']).default('0'), version: z.coerce.number().int().optional() }) } }, async (req, reply) => {
    const { row, ctx } = await docs.read(await s.actor(req), req.params.id);
    let doc = row.doc;
    if (req.query.version) { const [v] = await d.db.select().from(t.emailVersions).where(and(eq(t.emailVersions.emailId, row.id), eq(t.emailVersions.saveVersion, req.query.version))); if (!v) throw new GalleyError('NOT_FOUND', 'Version not found.'); doc = v.doc; }
    const all = compileVariants(doc, renderOptions(ctx, d.env.API_URL, req.query.annotate === '1')), v = req.query.variant ? all.find((x) => x.key === req.query.variant) : row.channel === 'signature' ? all[0] : all.at(-1);
    if (!v) throw new GalleyError('NOT_FOUND', 'That audience version does not exist.');
    return reply.header('content-security-policy', "default-src 'none'; img-src http: https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; sandbox allow-scripts").type('text/html; charset=utf-8').send(v.html);
  });
  app.post('/v1/emails/:id/qa', { schema: { tags, summary: 'Check quality and accessibility on every audience version', params: Id } }, async (req) => ({ data: (await docs.qa(await s.actor(req), req.params.id)).report }));
  app.get('/v1/qa/rules', { schema: { tags, summary: 'List quality rules' } }, async (req) => { await s.actor(req); return { data: Object.entries(QA_RULES).map(([id, r]) => ({ id, ...r })) }; });

  // ---------- Review ----------
  const rv = ['Review'];
  app.get('/v1/reviews', { schema: { tags: rv, summary: 'Reviews in progress' } }, async (req) => { const a = await s.actor(req); authorize(a, 'email.read', 'emails:read'); return { data: await reviews.inbox(a) }; });
  app.post('/v1/emails/:id/review', { schema: { tags: rv, summary: 'Request review', params: Id, body: z.object({ save_version: z.number().int() }) } }, async (req) => ({ data: await reviews.request(await s.actor(req), req.params.id, req.body.save_version) }));
  app.post('/v1/emails/:id/review/decision', { schema: { tags: rv, summary: 'Approve or request changes', params: Id, body: z.object({ decision: z.enum(['approved', 'changes_requested']), content_hash: z.string(), note: z.string().max(4000).optional() }) } }, async (req) => ({ data: await reviews.decide(await s.actor(req), req.params.id, { decision: req.body.decision, contentHash: req.body.content_hash, note: req.body.note }) }));
  app.get('/v1/emails/:id/comments', { schema: { tags: rv, summary: 'List comments', params: Id } }, async (req) => ({ data: await reviews.comments(await s.actor(req), req.params.id) }));
  app.post('/v1/emails/:id/comments', { schema: { tags: rv, summary: 'Add a comment', params: Id, body: z.object({ body: z.string().trim().min(1).max(4000), moduleId: z.number().int().optional(), elementId: z.number().int().optional(), variant: z.string().optional(), parentId: z.string().optional() }).strict() } }, async (req, reply) => reply.code(201).send({ data: await reviews.comment(await s.actor(req), req.params.id, req.body) }));
  app.post('/v1/emails/:id/comments/:commentId/resolve', { schema: { tags: rv, summary: 'Resolve or reopen a comment', params: Id.extend({ commentId: z.string() }), body: z.object({ resolved: z.boolean() }) } }, async (req) => ({ data: await reviews.resolve(await s.actor(req), req.params.id, req.params.commentId, req.body.resolved) }));

  // ---------- Localization ----------
  const loc = ['Localization'];
  app.post('/v1/emails/:id/localize', { schema: { tags: loc, summary: 'Create linked translations', params: Id, body: z.object({ languages: z.array(z.string()).min(1).max(20) }) } }, async (req, reply) => reply.code(201).send({ data: (await docs.localize(await s.actor(req), req.params.id, req.body.languages)).map(brief) }));
  app.get('/v1/emails/:id/drift', { schema: { tags: loc, summary: 'Compare a translation with its source', params: Id } }, async (req) => ({ data: await docs.drift(await s.actor(req), req.params.id) }));
  app.post('/v1/emails/:id/sync', { schema: { tags: loc, summary: 'Take structure from the source', params: Id, body: z.object({ save_version: z.number().int() }) } }, async (req) => write({ ...(await docs.syncSource(await s.actor(req), req.params.id, req.body.save_version)), applied: ['synced'] }));

  // ---------- AI ----------
  const ai = ['AI drafting'];
  /** A whole email takes a model longer than one suggestion does. The repairs share this time, and what passed is kept when it runs out. */
  const DRAFT_BUDGET_MS = 180_000;
  /** Model output is replayed through the normal write path, as the signed-in person, with the same checks as a hand edit. */
  const apply = async (actor: Actor, row: EmailRow, r: DraftResult, reason: string) => {
    const w = r.ops.length ? await docs.write(actor, row.id, { ops: r.ops, saveVersion: row.saveVersion, reason, ai: { how: 'generated', provider: r.provider, model: r.model } }) : { email: row, applied: [], declined: [] };
    await d.db.transaction((tx) => audit(tx, actor, 'ai.generated', { type: 'email', id: row.id }, { reason, provider: r.provider, model: r.model, rounds: r.rounds.map((x) => ({ attempted: x.attempted, accepted: x.accepted, declined: x.declined.map((y) => ({ rule: y.rule, message: y.message })) })), unresolved: r.unresolved.length + w.declined.length, flagged: r.flagged.length, ...(r.stopped ? { stopped: r.stopped } : {}), contentHash: w.email.contentHash }));
    return { data: { email: { ...brief(w.email), doc: w.email.doc }, applied: w.applied, declined: [...r.unresolved, ...w.declined], flagged: r.flagged, ...(r.stopped ? { stopped: r.stopped } : {}), rounds: r.rounds } };
  };
  app.post('/v1/ai/drafts', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } }, schema: { tags: ai, summary: 'Create a draft from a brief', description: '`declined` lists the places that kept the template\'s copy, `flagged` what is in the draft but needs a look, and `stopped` why repairs ended early.', body: z.object({ name: z.string().min(1).max(255), template_id: z.string(), brief: z.string().trim().min(20).max(MAX_BRIEF_CHARS), language: z.string().optional() }) } }, async (req, reply) => {
    const actor = await s.actor(req); authorize(actor, 'email.edit', 'emails:write');
    const [tpl] = await d.db.select({ doc: t.templates.doc }).from(t.templates).where(and(eq(t.templates.id, req.body.template_id), eq(t.templates.tenantId, actor.tenantId))); if (tpl?.doc.channel === 'signature') throw new GalleyError('VALIDATION', 'AI does not write signatures.');
    const cfg = await llmConfig(d, actor.tenantId), input = { name: req.body.name, templateId: req.body.template_id, lang: req.body.language, brief: req.body.brief };
    // Making the campaign is rehearsed and undone first, then done once there is copy for it. A model that fails leaves no blank campaign behind.
    let plan!: EmailRow; await d.db.transaction(async (tx) => { plan = await docs.createIn(tx, actor, input); tx.rollback(); }).catch((e: unknown) => { if (!(e instanceof TransactionRollbackError)) throw e; });
    const ctx = await loadLibrary(d.db, actor, plan.libraryId), written = await run(() => writeCopy(cfg, plan.doc, ctx, { kind: 'brief', brief: req.body.brief, lang: plan.lang, signal: AbortSignal.timeout(DRAFT_BUDGET_MS) }));
    return reply.code(201).send(await apply(actor, await docs.create(actor, input), written, 'Drafted from a brief'));
  });
  app.post('/v1/emails/:id/ai/translate', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } }, schema: { tags: ai, summary: 'Translate a linked version', params: Id, body: z.object({ save_version: z.number().int() }) } }, async (req) => {
    const actor = await s.actor(req); authorize(actor, 'email.edit', 'emails:write'); authorize(actor, 'email.edit', 'dynamic-content:write');
    const { row, ctx } = await docs.read({ ...actor, scopes: [...actor.scopes, 'emails:read'] }, req.params.id);
    if (row.channel === 'signature') throw new GalleyError('VALIDATION', 'AI does not write signatures.');
    if (!row.sourceId) throw new GalleyError('VALIDATION', 'Create a linked translation first.');
    if (row.saveVersion !== req.body.save_version) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Read it again first.', { current: row.saveVersion });
    const cfg = await llmConfig(d, actor.tenantId);
    return apply(actor, row, await run(() => writeCopy(cfg, row.doc, ctx, { kind: 'translate', lang: row.lang, signal: AbortSignal.timeout(DRAFT_BUDGET_MS) })), `Translated to ${row.lang}`);
  });
  app.post('/v1/briefs/read', { schema: { tags: ai, summary: 'Extract text from a brief file', consumes: ['multipart/form-data'] } }, async (req) => {
    authorize(await s.actor(req), 'email.edit', 'emails:write');
    const f = await req.file(); if (!f) throw new GalleyError('VALIDATION', 'Choose a file.');
    const body = await f.toBuffer();
    try { return { data: { name: f.filename, text: await readBrief(body, f.filename) } }; } catch (e) { throw new GalleyError('VALIDATION', (e as Error).message); }
  });

  // ---------- Release ----------
  const rel = ['Release'];
  app.get('/v1/emails/:id/deployments', { schema: { tags: rel, summary: 'Deployment history', params: Id } }, async (req) => ({ data: await release.history(await s.actor(req), req.params.id) }));
  app.post('/v1/emails/:id/preflight', { schema: { tags: rel, summary: 'Check a platform before deploying', params: Id, body: z.object({ connection_id: z.string() }) } }, async (req) => ({ data: await release.preflight(await s.actor(req), req.params.id, req.body.connection_id) }));
  app.post('/v1/emails/:id/deploy', { schema: { tags: rel, summary: 'Deploy an approved email to a platform', description: 'Rechecks approvals and quality on the server. Never sends to subscribers.', params: Id, body: z.object({ connection_id: z.string() }) } }, async (req) => ({ data: await release.deploy(await s.actor(req), req.params.id, req.body.connection_id) }));
  app.get('/v1/emails/:id/export', { schema: { tags: rel, summary: 'Export approved files', params: Id, querystring: z.object({ format: z.enum(['html', 'zip', 'eml']), variant: z.string().optional() }) } }, async (req, reply) => { const f = await release.exportAs(await s.actor(req), req.params.id, req.query.format, req.query.variant); return reply.header('content-disposition', `attachment; filename="${f.name}"`).header('x-content-type-options', 'nosniff').type(f.mime).send(typeof f.body === 'string' ? f.body : Buffer.from(f.body)); });
}
