import type { FastifyRequest } from 'fastify';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { elementsOf, type Doc } from '@galley/ast';
import { GalleyError, assertLibrary, authorize, runQa, type Actor } from '@galley/governance';
import { compileVariants } from '@galley/compiler';
import { fixIssues, introduced, proposeEdits, readBrief, readGuidelines, reviewCopy, tally, writeAudiences, type Proposal } from '@galley/ai';
import { t } from '../db/index.js';
import { audit } from '../services/audit.js';
import { ClientOp, loadEmail, renderOptions, type EmailRow } from '../services/documents.js';
import { ruleInsights } from '../services/insights.js';
import { loadLibrary, visibleSegmentSets, type LibraryContext } from '../services/library.js';
import { opHash, piecesOf, sealProposal, type ProposalKind } from '../services/proposals.js';
import { llmConfig, modelErrors } from '../services/settings.js';
import type { App, Services } from '../server.js';

const Id = z.object({ id: z.string() }), tags = ['AI suggestions'], save_version = z.number().int(), preview_variant = z.string().max(500).optional().describe('Also return preview HTML of the result for this audience key');
const config = { rateLimit: { max: 30, timeWindow: '10 minutes' } }, BUDGET_MS = 90_000;
const NOTE = 'Nothing is saved. To accept, send the `op` of each accepted change to `PATCH /v1/emails/{id}/content` with the returned `proposal`.';

/** AI suggests, the rules decide, a person accepts. No route here changes an email, a Brand Book or a review. */
export function aiRoutes(app: App, s: Services) {
  const { d, docs } = s, { db, env } = d;
  const checks = (ctx: LibraryContext) => (doc: Doc) => runQa(compileVariants(doc, renderOptions(ctx, env.API_URL, true)), ctx).issues;
  const start = async (req: FastifyRequest, id: string, version: number) => {
    const actor = await s.actor(req); authorize(actor, 'email.edit', 'emails:write');
    const { row, ctx } = await docs.read(actor, id);
    if (row.channel === 'signature') throw new GalleyError('VALIDATION', 'AI does not write signatures. Their words come from people’s details and from Legal.');
    if (row.status === 'deployed') throw new GalleyError('INVALID_STATE', 'Deployed emails cannot be edited. Copy it and edit the copy.');
    if (row.saveVersion !== version) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Read it again first.', { yours: version, current: row.saveVersion });
    return { actor, row, ctx, cfg: await llmConfig(d, actor.tenantId), common: { ...(row.brief ? { brief: row.brief } : {}), tryOp: docs.trial(actor, row, ctx), signal: AbortSignal.timeout(BUDGET_MS) } };
  };
  /** Signs the suggestions, records that they were made, and shows what the checks say about the result. */
  const finish = async (x: { actor: Actor; row: EmailRow; ctx: LibraryContext }, kind: ProposalKind, p: Proposal, o: { instruction?: string; variant?: string }) => {
    const { actor, row, ctx } = x, changes = p.changes.map((c) => ({ ...c, op: ClientOp.parse(c.op) })), at = new Map(changes.map((c, i) => [c.id, i])), qa = checks(ctx), before = qa(row.doc), after = qa(p.doc);
    const variants = o.variant === undefined ? [] : compileVariants(p.doc, renderOptions(ctx, env.API_URL)), shown = variants.find((v) => v.key === o.variant);
    if (o.variant !== undefined && !shown) throw new GalleyError('NOT_FOUND', 'That audience version does not exist in the result.');
    const seal = changes.length ? sealProposal(env.SECRET_KEY, { tenant: actor.tenantId, user: actor.userId, email: row.id, saveVersion: row.saveVersion, kind, provider: p.writer.provider, model: p.writer.model, ops: changes.map((c) => ({ hash: opHash(c.op), requires: c.requires.map((r) => at.get(r)!) })) }) : null;
    await db.transaction((tx) => audit(tx, actor, 'ai.proposed', { type: 'email', id: row.id }, { proposal: seal?.sealed.id ?? null, kind, provider: p.writer.provider, model: p.writer.model, saveVersion: row.saveVersion, ...(o.instruction ? { instruction: o.instruction.slice(0, 300) } : {}), changes: changes.map((c) => c.target.label).slice(0, 200), pieces: [...new Set(changes.flatMap((c) => piecesOf(c.op)))], rounds: p.rounds.map((r) => ({ ...r, declined: r.declined.slice(0, 100) })), flags: changes.reduce((n, c) => n + c.flags.length, 0) }));
    return { proposal: seal?.token ?? null, expires_at: seal ? new Date(seal.sealed.expires).toISOString() : null, save_version: row.saveVersion, writer: p.writer, changes, refused: p.refused, cannot: p.cannot, rounds: p.rounds, doc: p.doc, quality: { before: tally(before), after: tally(after), introduced: introduced(row.doc, before, after) }, ends_review: row.status !== 'draft' && changes.length > 0, ...(shown ? { preview: { variant: shown.key, label: shown.label, html: shown.html } } : {}) };
  };

  app.post('/v1/emails/:id/ai/propose', { config, schema: { tags, summary: 'Suggest edits from an instruction', description: NOTE, params: Id, body: z.object({ instruction: z.string().trim().min(3).max(1000), save_version, target: z.object({ module_id: z.number().int(), element_id: z.number().int(), audience: z.string().max(200).describe('Segment id or name') }).partial().strict().optional(), preview_variant }).strict() } }, async (req) => {
    const b = req.body, x = await start(req, req.params.id, b.save_version), aim = b.target, connected = x.actor.via !== 'session';
    if (aim?.audience) authorize(x.actor, 'email.edit', 'dynamic-content:write');
    const p = await modelErrors(() => proposeEdits(x.cfg, x.row.doc, x.ctx, { ...x.common, instruction: b.instruction, linked: !!x.row.sourceId, noAudiences: connected && !x.actor.scopes.includes('dynamic-content:write'), aim: { ...(aim?.module_id !== undefined ? { moduleId: aim.module_id } : {}), ...(aim?.element_id !== undefined ? { elementId: aim.element_id } : {}), ...(aim?.audience ? { audience: aim.audience } : {}) } }));
    return { data: await finish(x, 'edits', p, { instruction: b.instruction, variant: b.preview_variant }) };
  });

  app.post('/v1/emails/:id/ai/fix', { config, schema: { tags, summary: 'Suggest fixes for quality issues', description: `${NOTE} Each issue is marked \`fixed\` only when the same checks, run on the result, no longer find it.`, params: Id, body: z.object({ save_version, preview_variant }).strict() } }, async (req) => {
    const x = await start(req, req.params.id, req.body.save_version); authorize(x.actor, 'email.edit', 'dynamic-content:write');
    const srcs = [...new Set(x.row.doc.modules.flatMap((m) => [...elementsOf(m).flatMap((e) => (e.type === 'image' ? [e.src] : [])), ...(m.dynamic?.versions.flatMap((v) => Object.values(v.overrides).flatMap((o) => (o.src ? [o.src] : []))) ?? [])]).filter((u) => u.startsWith('asset:')))].map((u) => u.slice(6));
    const known = srcs.length ? await db.select({ id: t.assets.id, alt: t.assets.alt }).from(t.assets).where(and(eq(t.assets.tenantId, x.actor.tenantId), inArray(t.assets.id, srcs))) : [], source = x.row.sourceId ? await loadEmail(db, x.actor, x.row.sourceId).catch(() => null) : null;
    const p = await modelErrors(() => fixIssues(x.cfg, x.row.doc, x.ctx, { ...x.common, qa: checks(x.ctx), knownAlt: Object.fromEntries(known.map((a) => [`asset:${a.id}`, a.alt])), ...(source ? { knownTracking: source.doc.tracking } : {}) }));
    return { data: { ...(await finish(x, 'fixes', p, { variant: req.body.preview_variant })), issues: p.issues } };
  });

  app.post('/v1/emails/:id/ai/audiences', { config, schema: { tags, summary: 'Suggest copy for every audience in a Segment Set', description: `${NOTE} Figures, dates, prices and claims that are in a version but not in the base or the brief are listed under \`flags\`.`, params: Id, body: z.object({ segment_set_id: z.string().max(200).describe('Set id or name'), module_ids: z.array(z.number().int()).min(1).max(20).optional().describe('Leave out to use the modules that already have this set'), guidance: z.string().trim().max(1000).optional(), save_version, preview_variant }).strict() } }, async (req) => {
    const b = req.body, x = await start(req, req.params.id, b.save_version); authorize(x.actor, 'email.edit', 'dynamic-content:write');
    if (!x.ctx.library.segmentSetsEnabled) throw new GalleyError('VALIDATION', 'Segment Sets are not enabled for this library.');
    if (x.row.doc.channel !== 'email') throw new GalleyError('VALIDATION', 'Segment Sets apply to emails only.');
    // A module keeps the set it was given, even if an admin changed the library's copy since.
    const is = (y: { id: string; name: string }) => y.id === b.segment_set_id || y.name === b.segment_set_id, used = x.row.doc.modules.find((m) => m.dynamic && is(m.dynamic.set) && (!b.module_ids || b.module_ids.includes(m.id)))?.dynamic?.set, row = used ? undefined : (await visibleSegmentSets(db, x.actor.tenantId, x.ctx.row.id)).find(is), set = used ?? (row ? { ...row.data, id: row.id } : undefined);
    if (!set) throw new GalleyError('NOT_FOUND', 'That Segment Set is not available in this library.');
    const p = await modelErrors(() => writeAudiences(x.cfg, x.row.doc, x.ctx, { ...x.common, set, ...(b.module_ids ? { moduleIds: b.module_ids } : {}), ...(b.guidance ? { guidance: b.guidance } : {}) }));
    return { data: { ...(await finish(x, 'audiences', p, { instruction: b.guidance, variant: b.preview_variant })), segment_set: { id: set.id, name: set.name }, audiences: p.audiences } };
  });

  app.post('/v1/emails/:id/ai/review', { config, schema: { tags, summary: 'List what a legal reviewer may question', description: 'Advice only. It never blocks, approves or changes anything, and is not legal advice. A finding is returned only if its quote is really in the email.', params: Id, body: z.object({ save_version: save_version.optional() }).strict() } }, async (req) => {
    const actor = await s.actor(req); authorize(actor, 'comment.write', 'emails:read');
    const { row, ctx } = await docs.read(actor, req.params.id); if (row.channel === 'signature') throw new GalleyError('VALIDATION', 'The AI reviewer reads marketing copy, not signatures.');
    if (req.body.save_version !== undefined && row.saveVersion !== req.body.save_version) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Read it again first.', { yours: req.body.save_version, current: row.saveVersion });
    const cfg = await llmConfig(d, actor.tenantId), r = await modelErrors(() => reviewCopy(cfg, row.doc, ctx, { ...(row.brief ? { brief: row.brief } : {}), signal: AbortSignal.timeout(BUDGET_MS) }));
    await db.transaction((tx) => audit(tx, actor, 'ai.reviewed', { type: 'email', id: row.id }, { provider: r.writer.provider, model: r.writer.model, saveVersion: row.saveVersion, contentHash: row.contentHash, findings: r.findings.length, discarded: r.discarded, ...(r.unreviewed ? { unreviewed: r.unreviewed } : {}) }));
    return { data: { save_version: row.saveVersion, content_hash: row.contentHash, advisory: true, ...r } };
  });

  app.post('/v1/brand-books/:id/ai/propose', { config, schema: { tags, summary: 'Suggest Brand Book changes from a guideline file', description: 'Send one .docx, .pdf, .md or .txt file. Nothing is saved: a brand admin saves `data` with `PUT /v1/brand-books/{id}`.', params: Id, consumes: ['multipart/form-data'] } }, async (req) => {
    const actor = await s.actor(req); authorize(actor, 'brand.manage');
    const [book] = await db.select().from(t.brandBooks).where(and(eq(t.brandBooks.id, req.params.id), eq(t.brandBooks.tenantId, actor.tenantId)));
    const mine = book && actor.libraryIds.length ? await db.select({ id: t.libraries.id }).from(t.libraries).where(and(eq(t.libraries.brandBookId, book.id), inArray(t.libraries.id, actor.libraryIds))) : [];
    if (!book || (actor.libraryIds.length && !mine.length)) throw new GalleyError('NOT_FOUND', 'Brand Book not found.');
    if (!req.isMultipart()) throw new GalleyError('VALIDATION', 'Choose a file.');
    const f = await req.file(); if (!f) throw new GalleyError('VALIDATION', 'Choose a file.');
    const body = await f.toBuffer(); let text: string;
    try { text = await readBrief(body, f.filename); } catch (e) { throw new GalleyError('VALIDATION', (e as Error).message.replace(/^The brief\b/, 'The guideline')); }
    const cfg = await llmConfig(d, actor.tenantId), r = await modelErrors(() => readGuidelines(cfg, text, book.data, AbortSignal.timeout(BUDGET_MS)));
    await db.transaction((tx) => audit(tx, actor, 'ai.brand_proposed', { type: 'brand_book', id: book.id }, { provider: r.writer.provider, model: r.writer.model, file: f.filename.slice(0, 200), version: book.version, items: r.items.map((i) => `${i.label}: ${i.after}`.slice(0, 200)), discarded: r.discarded.length }));
    return { data: { brand_book: { id: book.id, name: book.name, version: book.version }, file: f.filename, ...r } };
  });

  app.get('/v1/insights/rules', { schema: { tags: ['Audit'], summary: 'Which rules refuse the most, and where', querystring: z.object({ days: z.coerce.number().int().min(1).max(365).default(30), library_id: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(20) }) } }, async (req) => {
    const actor = await s.actor(req); authorize(actor, 'brand.manage');
    const library = req.query.library_id ? (await loadLibrary(db, actor, req.query.library_id)).row.id : undefined; if (library) assertLibrary(actor, library);
    return { data: await ruleInsights(db, actor, { days: req.query.days, limit: req.query.limit, ...(library ? { libraryId: library } : {}) }) };
  });
}
