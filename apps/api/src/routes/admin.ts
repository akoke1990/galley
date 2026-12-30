import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { BrandBook, Condition, ElementPatch, LibraryConfig, ModuleDef, elementsOf, instantiate, type SegmentSet } from '@galley/ast';
import { GalleyError, ROLE_PERMISSIONS, applyOps, assertLibrary, authorize, can, type Declined, type Op } from '@galley/governance';
import { LLM_PROVIDERS, LlmError, complete, type LlmConfig } from '@galley/ai';
import { lastElementId, renderVariant } from '@galley/compiler';
import { PROVIDERS, assetConnector, chatConnector, cmsConnector, emailConnector, hrConnector, mailboxConnector, renderVendorConnector, reviewConnector, testSendConnector, verifyConnection, verifyLlmConnection, workConnector, type ConnectionConfig, type LlmVerifyInput } from '@galley/connectors';
import { PROFILES, SIMULATION_NOTE } from '@galley/renderer';
import { COOKIE, startSession } from '../auth.js';
import { checkPassword, encrypt, hashToken } from '../crypto.js';
import { t } from '../db/index.js';
import { audit, listAudit, verifyChain } from '../services/audit.js';
import { latestModules, loadLibrary, visibleSegmentSets } from '../services/library.js';
import { assertPublicUrl } from '../services/assets.js';
import { passwordAllowed } from '../services/directory.js';
import { MCP, McpService, briefReady } from '../services/mcp.js';
import { forgetCredentials, loadConnection, reaches, sealConnection, toConfig, upstream } from '../services/release.js';
import { renderOptions } from '../services/documents.js';
import { llmConfig } from '../services/settings.js';
import type { App, Services } from '../server.js';

const Id = z.object({ id: z.string() });
// A plain partial() would fill in the schema's defaults and silently reset fields the caller left out.
const LibraryPatch = z.object({ ...LibraryConfig.shape, qa: LibraryConfig.shape.qa.unwrap() }).partial().strict();
export function adminRoutes(app: App, s: Services) {
  const { d, docs, assets, renders } = s, { db, env } = d;

  // ---------- Session ----------
  const auth = ['Session'];
  app.post('/v1/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute', hook: 'preHandler' as const, keyGenerator: (r: { ip: string; body?: unknown }) => `${r.ip}:${String((r.body as { email?: string } | undefined)?.email).toLowerCase()}` } }, schema: { tags: auth, summary: 'Sign in', body: z.object({ email: z.email(), password: z.string().max(200) }) } }, async (req, reply) => {
    if (req.headers.origin && req.headers.origin !== new URL(env.WEB_URL).origin) throw new GalleyError('UNAUTHENTICATED', 'This request did not come from Galley.');
    const [u] = await db.select().from(t.users).where(eq(t.users.email, req.body.email.toLowerCase()));
    const ok = await checkPassword(req.body.password, u?.passwordHash);
    if (!u || !ok || u.disabled) throw new GalleyError('UNAUTHENTICATED', 'That email and password do not match.');
    // Said only after the password matched, so it reveals nothing about who has an account. Super admins keep passwords as a way back in.
    if (!(await passwordAllowed(db, u))) throw new GalleyError('PERMISSION_DENIED', 'Your company uses single sign-on. Sign in with your work account instead.', { reason: 'sso_required' });
    await startSession(db, env, reply, u.id);
    return reply.send({ data: { id: u.id, name: u.name, role: u.role } });
  });
  app.post('/v1/auth/logout', { schema: { tags: auth, summary: 'Sign out' } }, async (req, reply) => { await s.actor(req); const c = req.cookies[COOKIE]; if (c) await db.delete(t.sessions).where(eq(t.sessions.tokenHash, hashToken(c))); return reply.clearCookie(COOKIE, { path: '/' }).send({ ok: true }); });
  app.get('/v1/me', { schema: { tags: auth, summary: 'Who is signed in' } }, async (req) => { const a = await s.actor(req), [[x], [u]] = await Promise.all([db.select().from(t.tenants).where(eq(t.tenants.id, a.tenantId)), db.select().from(t.users).where(eq(t.users.id, a.userId))]); return { data: { id: a.userId, name: a.name, role: a.role, can_change_password: a.via === 'session' && !!u?.passwordHash && (await passwordAllowed(db, u)), via: a.via, client: a.clientName ?? null, scopes: a.scopes, permissions: ROLE_PERMISSIONS[a.role], tenant: { id: x!.id, name: x!.name } } }; });
  app.get('/v1/oauth/connections', { schema: { tags: auth, summary: 'Your connected assistants' } }, async (req) => { const a = await s.actor(req); const rows = await db.selectDistinctOn([t.oauthClients.id], { id: t.oauthClients.id, name: t.oauthClients.name, scopes: t.oauthTokens.scopes, since: t.oauthTokens.createdAt }).from(t.oauthTokens).innerJoin(t.oauthClients, eq(t.oauthClients.id, t.oauthTokens.clientId)).where(and(eq(t.oauthTokens.userId, a.userId), eq(t.oauthTokens.kind, 'refresh'), isNull(t.oauthTokens.revokedAt))); return { data: rows }; });
  app.delete('/v1/oauth/connections/:id', { schema: { tags: auth, summary: 'Disconnect an assistant', params: Id } }, async (req) => { const a = await s.actor(req); if (a.via !== 'session') throw new GalleyError('PERMISSION_DENIED', 'Sign in to manage connections.'); await db.transaction(async (tx) => { await tx.update(t.oauthTokens).set({ revokedAt: new Date() }).where(and(eq(t.oauthTokens.clientId, req.params.id), eq(t.oauthTokens.userId, a.userId), isNull(t.oauthTokens.revokedAt))); await audit(tx, a, 'connection.revoked', { type: 'oauth_client', id: req.params.id }); }); return { ok: true }; });

  // ---------- Libraries and brand ----------
  const lib = ['Libraries and brand'];
  app.get('/v1/libraries', { schema: { tags: lib, summary: 'List libraries' } }, async (req) => { const a = await s.actor(req); authorize(a, 'library.read', 'libraries:read'); const rows = await db.select().from(t.libraries).where(eq(t.libraries.tenantId, a.tenantId)).orderBy(asc(t.libraries.name)); return { data: rows.filter((r) => !a.libraryIds.length || a.libraryIds.includes(r.id)).map((r) => ({ id: r.id, key: r.key, name: r.name, region: r.region, brand_book_id: r.brandBookId, languages: r.config.languages })) }; });
  app.get('/v1/libraries/:id', { schema: { tags: lib, summary: 'Everything needed to work in a library', params: Id } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'library.read', 'libraries:read');
    const c = await loadLibrary(db, a, req.params.id), [tpl, sets] = await Promise.all([db.select().from(t.templates).where(eq(t.templates.libraryId, c.row.id)).orderBy(asc(t.templates.name)), visibleSegmentSets(db, a.tenantId, c.row.id)]);
    return { data: { id: c.row.id, key: c.row.key, name: c.row.name, region: c.row.region, config: c.library, brand: c.brand, brand_book_id: c.row.brandBookId, modules: c.modules, templates: tpl.map((x) => ({ id: x.id, name: x.name, description: x.description, channel: x.doc.channel, module_count: x.doc.modules.length })), segment_sets: sets.map((x) => ({ id: x.id, name: x.name, segments: x.data.segments })) } };
  });
  app.patch('/v1/libraries/:id/config', { schema: { tags: lib, summary: 'Change library rules', params: Id, body: LibraryPatch } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'brand.manage');
    return db.transaction(async (tx) => { const c = await loadLibrary(tx, a, req.params.id), config = LibraryConfig.parse({ ...c.library, ...req.body }); for (const p of config.tracking.params) if (p.pattern) try { new RegExp(p.pattern); } catch { throw new GalleyError('VALIDATION', `The format for ${p.key} is not a valid pattern.`); } await tx.update(t.libraries).set({ config }).where(eq(t.libraries.id, c.row.id)); await audit(tx, a, 'library.updated', { type: 'library', id: c.row.id }, { changed: Object.keys(req.body) }); return { data: config }; });
  });
  app.get('/v1/brand-books', { schema: { tags: lib, summary: 'List Brand Books' } }, async (req) => { const a = await s.actor(req); authorize(a, 'library.read', 'libraries:read'); return { data: await db.select().from(t.brandBooks).where(eq(t.brandBooks.tenantId, a.tenantId)).orderBy(asc(t.brandBooks.name), asc(t.brandBooks.id)) }; });
  app.put('/v1/brand-books/:id', { schema: { tags: lib, summary: 'Update a Brand Book', params: Id, body: z.object({ version: z.number().int(), data: BrandBook }) } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'brand.manage');
    return db.transaction(async (tx) => {
      const [b] = await tx.select().from(t.brandBooks).where(and(eq(t.brandBooks.id, req.params.id), eq(t.brandBooks.tenantId, a.tenantId))).for('update');
      if (!b) throw new GalleyError('NOT_FOUND', 'Brand Book not found.');
      if (b.version !== req.body.version) throw new GalleyError('VERSION_CONFLICT', 'Someone else changed this Brand Book. Reload it first.');
      const [n] = await tx.update(t.brandBooks).set({ data: req.body.data, name: req.body.data.name, version: b.version + 1, updatedAt: new Date() }).where(eq(t.brandBooks.id, b.id)).returning();
      const changed = (Object.keys(req.body.data) as (keyof typeof b.data)[]).filter((k) => JSON.stringify(b.data[k]) !== JSON.stringify(req.body.data[k]));
      await audit(tx, a, 'brand.updated', { type: 'brand_book', id: b.id }, { version: n!.version, changed: Object.fromEntries(changed.map((k) => [k, { from: b.data[k], to: req.body.data[k] }])) });
      return { data: n };
    });
  });

  // ---------- Modules, templates, segments ----------
  const mod = ['Modules and segments'];
  app.get('/v1/modules', { schema: { tags: mod, summary: 'List modules', description: 'Number new elements after `last_element_id`. A number from any earlier version still belongs to its old slot in emails that use it.' } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'library.read', 'libraries:read');
    const [rows, used] = await Promise.all([db.select().from(t.modules).where(eq(t.modules.tenantId, a.tenantId)).orderBy(asc(t.modules.key), desc(t.modules.version)), db.select().from(t.libraryModules).innerJoin(t.libraries, eq(t.libraries.id, t.libraryModules.libraryId)).where(eq(t.libraries.tenantId, a.tenantId))]);
    const keys = [...new Set(rows.map((r) => r.key))];
    return { data: keys.map((k) => { const mine = rows.filter((r) => r.key === k), pub = mine.find((r) => r.status === 'published'), draft = mine.find((r) => r.status === 'draft'); return { key: k, published: pub?.def ?? null, draft: draft?.def ?? null, last_element_id: Math.max(...mine.map((r) => lastElementId(r.def))), libraries: used.filter((u) => u.library_modules.moduleKey === k).map((u) => ({ id: u.libraries.id, name: u.libraries.name })) }; }) };
  });
  /** Spacing must be on the scale, and header pictures must be approved logos, in every Brand Book the module is used with. */
  const assertBrand = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], a: Awaited<ReturnType<typeof s.actor>>, def: ModuleDef, more: string[] = []) => {
    const used = await tx.select({ id: t.libraries.id }).from(t.libraryModules).innerJoin(t.libraries, eq(t.libraries.id, t.libraryModules.libraryId)).where(and(eq(t.libraries.tenantId, a.tenantId), eq(t.libraryModules.moduleKey, def.key)));
    const books = await tx.selectDistinctOn([t.brandBooks.id], { name: t.brandBooks.name, data: t.brandBooks.data }).from(t.brandBooks).innerJoin(t.libraries, eq(t.libraries.brandBookId, t.brandBooks.id)).where(and(eq(t.libraries.tenantId, a.tenantId), inArray(t.libraries.id, [...used.map((u) => u.id), ...more, ''])));
    for (const { name, data } of books) {
      const bad = [def.style.paddingY ?? 24, def.style.paddingX ?? 32].find((n) => n !== 0 && data.spacing.length > 0 && !data.spacing.includes(n));
      if (bad !== undefined) throw new GalleyError('GUARDRAIL_VIOLATION', `${bad} px is not on the spacing scale of ${name}. Use ${[0, ...data.spacing].join(', ')}.`, { rule: 'spacing', allowed: [0, ...data.spacing] });
      if (def.role === 'header' && data.logos.length) for (const e of elementsOf(def)) if (e.type === 'image' && !data.logos.some((l) => l.src === e.src)) throw new GalleyError('GUARDRAIL_VIOLATION', `The picture in ${def.name} is not an approved logo of ${name}.`, { rule: 'logo', allowed: data.logos.map((l) => l.name) });
    }
  };
  /** Saves the next version as a draft. Nothing changes for marketers until it is published. */
  const saveDraft = async (a: Awaited<ReturnType<typeof s.actor>>, def: ModuleDef) => db.transaction(async (tx) => {
    const ids = elementsOf(def).map((e) => e.id);
    if (new Set(ids).size !== ids.length) throw new GalleyError('VALIDATION', 'Every element in a module needs its own id.');
    await assertBrand(tx, a, def);
    const rows = await tx.select().from(t.modules).where(and(eq(t.modules.tenantId, a.tenantId), eq(t.modules.key, def.key))).orderBy(desc(t.modules.version)).for('update'), draft = rows.find((r) => r.status === 'draft'), version = draft?.version ?? (rows[0]?.version ?? 0) + 1, next = { ...def, version };
    if (draft) await tx.update(t.modules).set({ def: next, createdBy: a.userId }).where(eq(t.modules.id, draft.id)); else await tx.insert(t.modules).values({ tenantId: a.tenantId, key: def.key, version, status: 'draft', def: next, createdBy: a.userId });
    await audit(tx, a, 'module.saved', { type: 'module', id: def.key }, { version, name: def.name });
    return next;
  });
  app.post('/v1/modules', { schema: { tags: mod, summary: 'Save a module draft', body: ModuleDef } }, async (req) => { const a = await s.actor(req); authorize(a, 'module.manage'); return { data: await saveDraft(a, req.body) }; });
  app.post('/v1/modules/preview', { schema: { tags: mod, summary: 'Render a module that is not saved yet', body: z.object({ module: ModuleDef, library_id: z.string() }) } }, async (req) => { const a = await s.actor(req); authorize(a, 'module.manage'); const c = await loadLibrary(db, a, req.body.library_id), m = req.body.module; return { data: { html: renderVariant({ channel: m.channels[0]!, lang: 'en', settings: { title: m.name, subject: '', preheader: '' }, tracking: {}, modules: [instantiate(m, 1)] }, { key: 'p', label: 'Preview', selection: {}, rules: [] }, renderOptions(c, env.API_URL)).html } }; });
  app.post('/v1/modules/:key/publish', { schema: { tags: mod, summary: 'Publish a module draft', params: z.object({ key: z.string() }), body: z.object({ update_policy: z.enum(['mandatory', 'optional']), library_ids: z.array(z.string()).optional() }) } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'module.manage');
    return db.transaction(async (tx) => {
      const [x] = await tx.select().from(t.modules).where(and(eq(t.modules.tenantId, a.tenantId), eq(t.modules.key, req.params.key), eq(t.modules.status, 'draft'))).for('update');
      if (!x) throw new GalleyError('NOT_FOUND', 'There is no draft to publish.');
      const def = { ...x.def, updatePolicy: req.body.update_policy }; await assertBrand(tx, a, def, req.body.library_ids);
      await tx.update(t.modules).set({ status: 'published', def }).where(eq(t.modules.id, x.id));
      for (const l of req.body.library_ids ?? []) { const c = await loadLibrary(tx, a, l); await tx.insert(t.libraryModules).values({ libraryId: c.row.id, moduleKey: x.key, position: c.modules.length }).onConflictDoNothing(); }
      await audit(tx, a, 'module.published', { type: 'module', id: x.key }, { version: x.version, updatePolicy: req.body.update_policy, addedTo: req.body.library_ids ?? [] });
      return { data: def };
    });
  });
  app.delete('/v1/libraries/:id/modules/:key', { schema: { tags: mod, summary: 'Remove a module from a library', params: Id.extend({ key: z.string() }) } }, async (req) => { const a = await s.actor(req); authorize(a, 'module.manage'); return db.transaction(async (tx) => { const c = await loadLibrary(tx, a, req.params.id); if ([c.library.fixedHeader, c.library.fixedFooter].includes(req.params.key)) throw new GalleyError('VALIDATION', 'Choose a different fixed header or footer first.'); await tx.delete(t.libraryModules).where(and(eq(t.libraryModules.libraryId, c.row.id), eq(t.libraryModules.moduleKey, req.params.key))); await audit(tx, a, 'library.module_removed', { type: 'library', id: c.row.id }, { module: req.params.key }); return { ok: true }; }); });
  app.get('/v1/templates/:id', { schema: { tags: mod, summary: 'Read a template', params: Id } }, async (req) => { const a = await s.actor(req); authorize(a, 'library.read', 'emails:read'); const [x] = await db.select().from(t.templates).where(and(eq(t.templates.id, req.params.id), eq(t.templates.tenantId, a.tenantId))); if (!x) throw new GalleyError('NOT_FOUND', 'Template not found.'); assertLibrary(a, x.libraryId); return { data: { id: x.id, name: x.name, description: x.description, library_id: x.libraryId, doc: x.doc } }; });
  app.post('/v1/templates', { schema: { tags: mod, summary: 'Save an email as a template', body: z.object({ email_id: z.string(), name: z.string().min(1).max(200), description: z.string().max(500).default('') }) } }, async (req, reply) => { const a = await s.actor(req); authorize(a, 'module.manage'); const { row } = await docs.read(a, req.body.email_id); return db.transaction(async (tx) => { const [x] = await tx.insert(t.templates).values({ tenantId: a.tenantId, libraryId: row.libraryId, name: req.body.name, description: req.body.description, doc: row.doc }).returning(); await audit(tx, a, 'template.created', { type: 'template', id: x!.id }, { name: x!.name, emailId: row.id }); return { data: { id: x!.id, name: x!.name } }; }).then((x) => reply.code(201).send(x)); });
  app.get('/v1/segments', { schema: { tags: mod, summary: 'List audience segments' } }, async (req) => { const a = await s.actor(req); authorize(a, 'library.read', 'dynamic-content:read'); const see = (ids: string[]) => !ids.length || !a.libraryIds.length || ids.some((i) => a.libraryIds.includes(i)); return { data: (await db.select().from(t.segments).where(eq(t.segments.tenantId, a.tenantId)).orderBy(asc(t.segments.name))).filter((x) => see(x.libraryIds)) }; });
  app.post('/v1/segments', { schema: { tags: mod, summary: 'Create a segment', body: z.object({ name: z.string().min(1).max(100), condition: Condition, library_ids: z.array(z.string()).default([]) }) } }, async (req, reply) => { const a = await s.actor(req); authorize(a, 'segment.manage'); for (const l of req.body.library_ids) await loadLibrary(db, a, l); return db.transaction(async (tx) => { const [x] = await tx.insert(t.segments).values({ tenantId: a.tenantId, name: req.body.name, condition: req.body.condition, libraryIds: req.body.library_ids }).returning(); await audit(tx, a, 'segment.created', { type: 'segment', id: x!.id }, { name: x!.name, condition: x!.condition }); return { data: x }; }).then((x) => reply.code(201).send(x)); });
  app.get('/v1/segment-sets', { schema: { tags: mod, summary: 'List Segment Sets for a library', querystring: z.object({ library_id: z.string() }) } }, async (req) => { const a = await s.actor(req); authorize(a, 'library.read', 'dynamic-content:read'); const c = await loadLibrary(db, a, req.query.library_id); if (!c.library.segmentSetsEnabled) return { data: [], meta: { supported: false } }; return { data: (await visibleSegmentSets(db, a.tenantId, c.row.id)).map((x) => ({ id: x.id, name: x.name, segments: x.data.segments, library_ids: x.libraryIds })), meta: { supported: true } }; });
  app.post('/v1/segment-sets', { schema: { tags: mod, summary: 'Create a Segment Set from ordered segments', body: z.object({ name: z.string().min(1).max(100), segment_ids: z.array(z.string()).min(1).max(15), fallback_name: z.string().min(1).max(100).default('Everyone else'), library_ids: z.array(z.string()).default([]) }) } }, async (req, reply) => {
    const a = await s.actor(req); authorize(a, 'segment.manage'); for (const l of req.body.library_ids) await loadLibrary(db, a, l);
    const rows = await db.select().from(t.segments).where(eq(t.segments.tenantId, a.tenantId)), list = req.body.segment_ids.map((i) => { const r = rows.find((x) => x.id === i); if (!r) throw new GalleyError('NOT_FOUND', 'One of those segments no longer exists.'); return { id: r.id, name: r.name, condition: r.condition }; });
    const data: SegmentSet = { id: 'new', name: req.body.name, locked: true, segments: [...list, { id: 'fallback', name: req.body.fallback_name, condition: null }] };
    return db.transaction(async (tx) => { const [x] = await tx.insert(t.segmentSets).values({ tenantId: a.tenantId, name: req.body.name, data, libraryIds: req.body.library_ids }).returning(); await audit(tx, a, 'segment_set.created', { type: 'segment_set', id: x!.id }, { name: x!.name, segments: data.segments.map((q) => q.name) }); return { data: { id: x!.id, name: x!.name, segments: data.segments } }; }).then((x) => reply.code(201).send(x));
  });

  // ---------- Images ----------
  const img = ['Images'], view = (r: typeof t.assets.$inferSelect) => ({ id: r.id, src: `asset:${r.id}`, url: `${env.API_URL}/a/${r.id}`, name: r.name, width: r.width, height: r.height, bytes: r.bytes, alt: r.alt, approved: r.approved });
  app.get('/a/:id', { schema: { tags: img, summary: 'Serve an image', params: Id } }, async (req, reply) => { const [x] = await db.select().from(t.assets).where(eq(t.assets.id, req.params.id)); if (!x) throw new GalleyError('NOT_FOUND', 'Image not found.'); return reply.header('cache-control', 'public, max-age=31536000, immutable').header('x-content-type-options', 'nosniff').header('access-control-allow-origin', '*').header('cross-origin-resource-policy', 'cross-origin').type(x.mime).send((await d.storage.get(x.objectKey)).body); });
  app.get('/v1/images', { schema: { tags: img, summary: 'Browse the gallery', querystring: z.object({ name: z.string().optional(), email_id: z.string().optional(), page: z.coerce.number().int().min(1).default(1), page_size: z.coerce.number().int().min(1).max(60).default(24) }) } }, async (req) => { const r = await assets.gallery(await s.actor(req), { name: req.query.name, emailId: req.query.email_id, page: req.query.page, pageSize: req.query.page_size }); return { data: r.rows.map(view), meta: { total: r.total } }; });
  app.post('/v1/images', { schema: { tags: img, summary: 'Upload an image', consumes: ['multipart/form-data'], querystring: z.object({ email_id: z.string().optional(), alt: z.string().max(250).optional(), approve: z.enum(['1']).optional() }) } }, async (req, reply) => { const a = await s.actor(req), f = await req.file(); if (!f) throw new GalleyError('VALIDATION', 'Choose an image.'); return reply.code(201).send({ data: view(await assets.upload(a, { body: await f.toBuffer(), name: f.filename, alt: req.query.alt, emailId: req.query.email_id, approve: req.query.approve === '1' })) }); });
  app.post('/v1/images/from-urls', { schema: { tags: img, summary: 'Copy images from public https links', body: z.object({ email_id: z.string(), urls: z.array(z.string().max(2048)).min(1).max(5) }) } }, async (req, reply) => reply.code(201).send({ data: (await assets.uploadUrls(await s.actor(req), req.body.email_id, req.body.urls)).map(view) }));
  app.post('/v1/images/sessions', { schema: { tags: img, summary: 'Create a single-use upload link', body: z.object({ email_id: z.string(), labels: z.array(z.string().max(80)).min(1).max(5) }) } }, async (req, reply) => reply.code(201).send({ data: await assets.startSession(await s.actor(req), req.body.email_id, req.body.labels) }));
  app.get('/v1/images/sessions/:id', { schema: { tags: img, summary: 'Check an upload link', params: Id } }, async (req) => { const r = await assets.checkSession(await s.actor(req), req.params.id); return { data: { ...r, images: r.images.map(view) } }; });
  const page = (body: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Upload images</title><style>body{font:16px/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#16202c}label{display:block;margin:1rem 0;font-weight:600}input{display:block;margin-top:.25rem}button{font:inherit;font-weight:600;padding:.6rem 1.1rem;background:#0e4c49;color:#fff;border:0;border-radius:6px}</style>${body}</html>`;
  const html = (x: string) => x.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  app.get('/u/:token', { schema: { hide: true, params: z.object({ token: z.string() }) } }, async (req, reply) => { reply.type('text/html').header('referrer-policy', 'no-referrer').header('cache-control', 'no-store'); try { const x = await assets.sessionByToken(req.params.token); return reply.send(page(`<h1>Upload images</h1><p>PNG, JPG or GIF, up to 3.5 MB each. This link works once.</p><form method="post" enctype="multipart/form-data">${x.labels.map((l, i) => `<label>${html(l)}<input type="file" name="file${i}" accept="image/png,image/jpeg,image/gif"${i ? '' : ' required'}></label>`).join('')}<button>Upload</button></form>`)); } catch (e) { return reply.code(404).send(page(`<h1>Link expired</h1><p>${html((e as Error).message)}</p>`)); } });
  app.post('/u/:token', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { hide: true, params: z.object({ token: z.string() }) } }, async (req, reply) => { const files = []; for await (const f of req.files({ limits: { files: 5 } })) { const body = await f.toBuffer(); if (body.length) files.push({ body, name: f.filename }); } reply.type('text/html'); try { const r = await assets.finishSession(req.params.token, files); return reply.send(page(`<h1>Uploaded ${r.length} ${r.length === 1 ? 'image' : 'images'}</h1><p>You can close this page and return to your assistant.</p>`)); } catch (e) { return reply.code(422).send(page(`<h1>Upload failed</h1><p>${html(e instanceof GalleyError ? e.message : 'Try again.')}</p>`)); } });

  // ---------- Renders ----------
  const ren = ['Render tests'], rview = (r: typeof t.renders.$inferSelect) => ({ id: r.id, kind: r.kind, status: r.status, email_id: r.emailId, content_hash: r.contentHash, error: r.error, created_at: r.createdAt, share_url: `${env.WEB_URL}/share/${r.shareToken}`, note: SIMULATION_NOTE, file_url: r.objectKey ? `${env.API_URL}/share/${r.shareToken}/proof.pdf` : null, shots: r.items.map((i, n) => ({ profile: i.profileId, client: i.label, variant: i.variant, width: i.width, height: i.height, removed: i.removed, url: `${env.API_URL}/share/${r.shareToken}/${n}.png` })) });
  app.get('/v1/render-profiles', { schema: { tags: ren, summary: 'List client profiles' } }, async (req) => { await s.actor(req); return { data: PROFILES, meta: { note: SIMULATION_NOTE } }; });
  app.post('/v1/renders', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } }, schema: { tags: ren, summary: 'Start a render test', description: 'Send a saved email or raw HTML. Captures are simulations in Chromium, not real clients.', body: z.object({ email_id: z.string().optional(), html: z.string().max(500_000).optional(), profiles: z.array(z.string()).max(20).optional(), kind: z.enum(['shots', 'pdf']).optional() }).strict() } }, async (req, reply) => reply.code(202).send({ data: rview(await renders.request(await s.actor(req), { emailId: req.body.email_id, html: req.body.html, profileIds: req.body.profiles, kind: req.body.kind })) }));
  app.get('/v1/renders/:id', { schema: { tags: ren, summary: 'Get render results', params: Id } }, async (req) => ({ data: rview(await renders.get(await s.actor(req), req.params.id)) }));
  app.get('/v1/emails/:id/renders', { schema: { tags: ren, summary: 'List an email’s renders', params: Id } }, async (req) => { const a = await s.actor(req), { row } = await docs.read(a, req.params.id); return { data: (await db.select().from(t.renders).where(eq(t.renders.emailId, row.id)).orderBy(desc(t.renders.createdAt)).limit(20)).map(rview) }; });
  const shared = async (token: string) => { const [r] = await db.select().from(t.renders).where(eq(t.renders.shareToken, token)); if (!r || r.createdAt < new Date(Date.now() - 30 * 864e5)) throw new GalleyError('NOT_FOUND', 'This link is not valid or has expired.'); return r; };
  app.get('/share/:token', { schema: { tags: ren, summary: 'Shared render results (no sign-in, 30 days)', params: z.object({ token: z.string() }) } }, async (req) => { const r = await shared(req.params.token); return { data: { ...rview(r), name: (r.request.name as string) ?? 'HTML render' } }; });
  app.get('/share/:token/:file', { schema: { hide: true, params: z.object({ token: z.string(), file: z.string().regex(/^(\d+\.png|proof\.pdf)$/) }) } }, async (req, reply) => { const r = await shared(req.params.token), pdf = req.params.file === 'proof.pdf', key = pdf ? r.objectKey : r.items[parseInt(req.params.file)]?.objectKey; if (!key) throw new GalleyError('NOT_FOUND', 'File not found.'); return reply.header('cache-control', 'private, max-age=3600').header('cross-origin-resource-policy', 'cross-origin').type(pdf ? 'application/pdf' : 'image/png').send((await d.storage.get(key)).body); });

  // ---------- Connections ----------
  const hub = new McpService(d), con = ['Settings'], cview = (c: typeof t.connections.$inferSelect) => ({ id: c.id, provider: c.provider, kind: PROVIDERS[c.provider as keyof typeof PROVIDERS]?.kind, name: c.name, sandbox: c.sandbox, library_ids: c.libraryIds, results: PROVIDERS[c.provider as keyof typeof PROVIDERS]?.results ?? null }), adminView = (c: typeof t.connections.$inferSelect) => ({ ...cview(c), base_url: c.baseUrl, settings: c.settings });
  app.get('/v1/connections', { schema: { tags: con, summary: 'List connected platforms' } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'email.read', 'emails:read');
    // Everyone sees the platforms they can use. Addresses and settings are for the admins who manage them.
    const admin = a.via === 'session' && can(a.role, 'settings.manage'), view = admin ? adminView : cview, ready = await briefReady(db, a.tenantId);
    const rows = await db.select().from(t.connections).where(and(eq(t.connections.tenantId, a.tenantId), isNull(t.connections.disconnectedAt))).orderBy(asc(t.connections.name));
    /* A tool server counts as a work tool once it can get briefs. */
    return { data: rows.filter((c) => admin || reaches(a, c)).flatMap((c) => (c.provider !== MCP ? [view(c)] : ready.has(c.id) ? [{ ...view(c), kind: 'work' }] : [])) };
  });
  app.get('/v1/providers', { schema: { tags: con, summary: 'List platforms that can be connected' } }, async (req) => { authorize(await s.actor(req), 'settings.manage'); return { data: { connections: Object.values(PROVIDERS), llm: LLM_PROVIDERS } }; });
  app.post('/v1/connections', { schema: { tags: con, summary: 'Connect a platform', body: z.object({ provider: z.string(), name: z.string().min(1).max(100), base_url: z.url(), auth_url: z.url().optional(), credentials: z.record(z.string(), z.string()), settings: z.record(z.string(), z.unknown()).default({}), library_ids: z.array(z.string()).default([]) }) } }, async (req, reply) => {
    const a = await s.actor(req); authorize(a, 'settings.manage'); const b = req.body, p = (Object.hasOwn(PROVIDERS, b.provider) ? PROVIDERS[b.provider as keyof typeof PROVIDERS] : undefined);
    if (!p) throw new GalleyError('VALIDATION', 'That platform is not supported.');
    const cfg: ConnectionConfig = { provider: p.id, baseUrl: b.base_url, ...(b.auth_url ? { authUrl: b.auth_url } : {}), credentials: b.credentials, settings: b.settings };
    // Only the bundled sandbox may be a local address. Anything else would let the server probe its own network.
    const inSandbox = (u: string) => { const x = new URL(u); return x.origin === new URL(env.SANDBOX_URL).origin && !x.username && !x.password; }, urls = [b.base_url, ...(b.auth_url ? [b.auth_url] : [])], sandbox = urls.every(inSandbox);
    if (!sandbox) for (const u of urls) await assertPublicUrl(u);
    try {
      if (p.kind === 'email') emailConnector(cfg);
      else if (p.kind === 'test_send') testSendConnector(cfg);
      else if (p.kind === 'work') workConnector(cfg);
      else if (p.kind === 'assets') assetConnector(cfg);
      else if (p.kind === 'people') hrConnector(cfg);
      else if (p.kind === 'mailbox') mailboxConnector(cfg);
      else if (p.kind === 'cms') cmsConnector(cfg);
      else if (p.kind === 'chat') chatConnector(cfg);
      else if (p.kind === 'render') renderVendorConnector(cfg);
      else reviewConnector(cfg);
    } catch (e) { throw new GalleyError('VALIDATION', (e as Error).message); }
    const c = await db.transaction(async (tx) => { const [row] = await tx.insert(t.connections).values({ tenantId: a.tenantId, provider: p.id, name: b.name, ...sealConnection(p.id, b.base_url, b.credentials, env.SECRET_KEY), authUrl: b.auth_url ?? null, settings: b.settings, sandbox, libraryIds: b.library_ids }).returning(); await audit(tx, a, 'connection.created', { type: 'connection', id: row!.id }, { provider: p.id, name: b.name }); return row!; });
    return reply.code(201).send({ data: adminView(c) });
  });
  app.patch('/v1/connections/:id', { schema: { tags: con, summary: 'Rename a connection or change who can use it', params: Id, body: z.object({ name: z.string().min(1).max(100), library_ids: z.array(z.string()) }).partial().strict() } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'settings.manage'); for (const l of req.body.library_ids ?? []) await loadLibrary(db, a, l);
    return db.transaction(async (tx) => { const [c] = await tx.update(t.connections).set({ ...(req.body.name ? { name: req.body.name } : {}), ...(req.body.library_ids ? { libraryIds: req.body.library_ids } : {}) }).where(and(eq(t.connections.id, req.params.id), eq(t.connections.tenantId, a.tenantId), isNull(t.connections.disconnectedAt))).returning(); if (!c) throw new GalleyError('NOT_FOUND', 'Connection not found.'); await audit(tx, a, 'connection.updated', { type: 'connection', id: c.id }, { name: c.name, libraries: c.libraryIds }); return { data: adminView(c) }; });
  });
  app.delete('/v1/connections/:id', { schema: { tags: con, summary: 'Disconnect a platform and erase its credentials', params: Id } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'settings.manage');
    const gone = await db.transaction(async (tx) => { const [was] = await tx.select().from(t.connections).where(and(eq(t.connections.id, req.params.id), eq(t.connections.tenantId, a.tenantId))).for('update'); const [c] = await tx.update(t.connections).set({ disconnectedAt: new Date(), ...(was ? forgetCredentials(was) : {}) }).where(and(eq(t.connections.id, req.params.id), eq(t.connections.tenantId, a.tenantId), isNull(t.connections.disconnectedAt))).returning(); if (!c) throw new GalleyError('NOT_FOUND', 'Connection not found.'); if (c.provider === MCP) await hub.forget(tx, c.id); await audit(tx, a, 'connection.removed', { type: 'connection', id: c.id }, { provider: c.provider, name: c.name }); return was!; });
    if (gone.provider === MCP) await hub.revoke(gone);
    return { ok: true };
  });
  app.post('/v1/connections/:id/verify', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { tags: con, summary: 'Check that a connected platform answers', description: 'Signs in and makes one request that only reads. `state` is `ok`, `failed` or `not_checked`. `not_checked` means nothing could be learned without posting, sending or paying, and `detail` says how to find out.', params: Id } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'settings.manage');
    const conn = await loadConnection(db, a.tenantId, req.params.id);
    if (conn.provider === MCP) throw new GalleyError('VALIDATION', 'Use the MCP server tools refresh to verify an MCP tool server.');
    const r = await verifyConnection(toConfig(conn, env.SECRET_KEY));
    return { data: conn.sandbox && r.ok ? { ...r, detail: `${r.detail} Galley’s own practice server answered, not the real platform.` } : r };
  });
  const reach = async (a: Awaited<ReturnType<typeof s.actor>>, id: string) => { const c = await loadConnection(db, a.tenantId, id); if (!reaches(a, c)) throw new GalleyError('NOT_FOUND', 'Connection not found.'); return c; };
  app.get('/v1/connections/:id/assets', { schema: { tags: img, summary: 'Browse a connected picture library', params: Id, querystring: z.object({ path: z.string().max(2000).default('/') }) } }, async (req) => { const a = await s.actor(req); authorize(a, 'image.upload', 'images:write'); const c = await reach(a, req.params.id); try { return { data: await assetConnector(toConfig(c, env.SECRET_KEY)).browse(req.query.path) }; } catch (e) { throw upstream(e); } });
  app.post('/v1/connections/:id/assets/import', { schema: { tags: img, summary: 'Copy a picture from a connected library', params: Id, body: z.object({ path: z.string().min(1).max(2000), alt: z.string().max(250).optional(), email_id: z.string().optional(), approve: z.boolean().default(false) }).strict() } }, async (req, reply) => {
    const a = await s.actor(req), b = req.body; authorize(a, 'image.upload', 'images:write'); if (b.approve) authorize(a, 'brand.manage'); const c = await reach(a, req.params.id);
    let file: Awaited<ReturnType<ReturnType<typeof assetConnector>['fetch']>>; try { file = await assetConnector(toConfig(c, env.SECRET_KEY)).fetch(b.path); } catch (e) { throw upstream(e); }
    const row = await assets.upload(a, { body: file.body, name: file.name, alt: b.alt ?? file.title, emailId: b.email_id, approve: b.approve });
    await db.transaction((tx) => audit(tx, a, 'image.imported', { type: 'image', id: row.id }, { connection: c.name, path: b.path }));
    return reply.code(201).send({ data: view(row) });
  });
  app.get('/v1/settings/llm', { schema: { tags: con, summary: 'Which model writes drafts' } }, async (req) => { const a = await s.actor(req); authorize(a, 'library.read', 'libraries:read'); const c = await llmConfig(d, a.tenantId); return { data: { provider: c.provider, label: LLM_PROVIDERS.find((p) => p.id === c.provider)?.label, model: c.model, base_url: c.baseUrl ?? null, has_key: !!c.apiKey } }; });
  app.put('/v1/settings/llm', { schema: { tags: con, summary: 'Choose the model that writes drafts', body: z.object({ provider: z.enum(LLM_PROVIDERS.map((p) => p.id)), model: z.string().min(1).max(200), base_url: z.url().optional(), api_key: z.string().max(500).optional() }) } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'settings.manage'); const b = req.body, p = LLM_PROVIDERS.find((x) => x.id === b.provider)!, [old] = await db.select().from(t.llmConfigs).where(eq(t.llmConfigs.tenantId, a.tenantId));
    // A saved key is reused only for the same provider and address, so it can't be redirected to another host.
    const same = old && old.provider === b.provider && (old.baseUrl ?? undefined) === b.base_url, apiKey = b.api_key ? encrypt(b.api_key, env.SECRET_KEY) : same ? old.apiKey : null;
    if (p.needsKey && !apiKey) throw new GalleyError('VALIDATION', 'Enter an API key.');
    if (p.needsUrl && !b.base_url) throw new GalleyError('VALIDATION', 'Enter the endpoint address.');
    const v = { provider: b.provider, model: b.model, baseUrl: p.needsUrl ? b.base_url! : null, apiKey, updatedAt: new Date() };
    await db.transaction(async (tx) => { await tx.insert(t.llmConfigs).values({ tenantId: a.tenantId, ...v }).onConflictDoUpdate({ target: t.llmConfigs.tenantId, set: v }); await audit(tx, a, 'llm.updated', { type: 'settings', id: 'llm' }, { provider: b.provider, model: b.model }); });
    return { ok: true };
  });
  app.post('/v1/settings/llm/test', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { tags: con, summary: 'Send a short test to the model' } }, async (req) => { const a = await s.actor(req); authorize(a, 'settings.manage'); const cfg: LlmConfig = await llmConfig(d, a.tenantId); if (cfg.provider === 'mock') return { data: { ok: true, message: 'The built-in sample writer is ready.' } }; try { await complete(cfg, { system: 'Reply with JSON.', user: 'Return {"ok":true}.', schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } }, effort: 'low' }); return { data: { ok: true, message: `${cfg.model} answered.` } }; } catch (e) { if (e instanceof LlmError) return { data: { ok: false, message: e.message } }; throw e; } });
  app.post('/v1/settings/llm/verify', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { tags: con, summary: 'Ask a model provider about its key and model', description: 'Reads the provider’s model list and writes nothing, so it doesn’t show that the model answers. `POST /v1/settings/llm/test` does.', body: z.object({ provider: z.enum(LLM_PROVIDERS.map((p) => p.id)), model: z.string().min(1).max(200).optional(), base_url: z.url().optional(), api_key: z.string().max(500).optional() }).partial().optional() } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'settings.manage');
    const saved = await llmConfig(d, a.tenantId), b = req.body;
    const provider = (b?.provider ?? saved.provider) as LlmVerifyInput['provider'];
    const baseUrl = b?.provider ? b.base_url : (b?.base_url ?? saved.baseUrl);
    const sameTarget = provider === saved.provider && (baseUrl ?? undefined) === (saved.baseUrl ?? undefined);
    const apiKey = b?.api_key ?? (sameTarget ? saved.apiKey : undefined);
    const model = b?.model ?? (b?.provider ? undefined : saved.model);
    return { data: await verifyLlmConnection({ provider, ...(model ? { model } : {}), ...(baseUrl ? { baseUrl } : {}), ...(apiKey ? { apiKey } : {}) }) };
  });

  // ---------- Audit ----------
  const aud = ['Audit'];
  app.get('/v1/audit', { schema: { tags: aud, summary: 'Read the audit trail', querystring: z.object({ target_id: z.string().optional(), action: z.string().max(60).optional(), before: z.coerce.number().int().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }) } }, async (req) => { const a = await s.actor(req); if (a.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'The audit trail is available in the app only.'); if (req.query.target_id && !ROLE_PERMISSIONS[a.role].includes('audit.read')) await docs.read(a, req.query.target_id); else authorize(a, 'audit.read'); return { data: await listAudit(db, a.tenantId, { targetId: req.query.target_id, action: req.query.action, before: req.query.before, limit: req.query.limit }) }; });
  app.get('/v1/audit/verify', { schema: { tags: aud, summary: 'Recompute the hash chain' } }, async (req) => { const a = await s.actor(req); if (a.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'The audit trail is available in the app only.'); authorize(a, 'audit.read'); return { data: await verifyChain(db, a.tenantId) }; });
  app.get('/v1/audit/export', { schema: { tags: aud, summary: 'Export the audit trail', querystring: z.object({ format: z.enum(['json', 'csv']) }) } }, async (req, reply) => {
    const a = await s.actor(req); if (a.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'The audit trail is available in the app only.'); authorize(a, 'audit.read');
    const rows = await db.select().from(t.auditLog).where(eq(t.auditLog.tenantId, a.tenantId)).orderBy(asc(t.auditLog.seq)), chain = await verifyChain(db, a.tenantId), stamp = new Date().toISOString().slice(0, 10);
    if (req.query.format === 'json') return reply.header('content-disposition', `attachment; filename="audit-${stamp}.json"`).send({ exportedAt: new Date().toISOString(), chain, entries: rows });
    // A leading apostrophe stops spreadsheets from running cell text as a formula.
    const cell = (v: unknown) => { const x = typeof v === 'object' ? JSON.stringify(v) : String(v); return `"${(/^[=+\-@\t\r]/.test(x) ? `'${x}` : x).replace(/"/g, '""')}"`; };
    const cols = ['seq', 'at', 'actorName', 'via', 'action', 'targetType', 'targetId', 'data', 'prevHash', 'hash'] as const;
    return reply.header('content-disposition', `attachment; filename="audit-${stamp}.csv"`).type('text/csv; charset=utf-8').send([cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n'));
  });

  // ---------- Figma ----------
  const fig = ['Figma'];
  const FigmaModule = z.object({ key: z.string(), version: z.number().int(), order: z.number().int(), elements: z.array(z.object({ id: z.number().int(), patch: ElementPatch })) });
  const figmaOps = (mods: z.infer<typeof FigmaModule>[], ids: Map<number, number>): Exclude<Op, { op: 'apply_segment_set' }>[] => mods.flatMap((m) => m.elements.map((e) => ({ op: 'update_element' as const, moduleId: ids.get(m.order)!, elementId: e.id, patch: e.patch })));
  // Paths come back with the plugin's own module order, so it can point at the right layer.
  const relabel = (list: Declined[], ids: Map<number, number>) => { const back = new Map([...ids].map(([o, i]) => [String(i), String(o)])); return list.map((x) => ({ ...x, path: x.path.replace(/^modules\.(\d+)/, (_m, i: string) => `modules.${back.get(i) ?? i}`) })); };
  app.post('/v1/figma/validate', { schema: { tags: fig, summary: 'Check a design against module rules', body: z.object({ libraryId: z.string(), modules: z.array(FigmaModule).max(60) }) } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'library.read', 'libraries:read');
    const c = await loadLibrary(db, a, req.body.libraryId), mods = [...req.body.modules].sort((x, y) => x.order - y.order), ids = new Map(mods.map((m, i) => [m.order, i + 1]));
    const doc = { channel: 'email' as const, lang: c.library.languages[0]!, settings: { title: '', subject: '', preheader: '' }, tracking: {}, modules: mods.map((m, i) => { const def = c.modules.find((x) => x.key === m.key); if (!def) throw new GalleyError('VALIDATION', `Module "${m.key}" is not in this library.`); return instantiate(def, i + 1); }) };
    const r = applyOps(doc, figmaOps(mods, ids), c);
    return { data: { applied: r.applied, declined: relabel(r.declined, ids) } };
  });
  app.post('/v1/figma/drafts', { schema: { tags: fig, summary: 'Create a draft from a design', body: z.object({ libraryId: z.string(), templateId: z.string().optional(), name: z.string().min(1).max(255), language: z.string().optional(), modules: z.array(FigmaModule).min(1).max(60) }) } }, async (req, reply) => {
    const a = await s.actor(req), c = await loadLibrary(db, a, req.body.libraryId), fixed = [c.library.fixedHeader, c.library.fixedFooter], mods = [...req.body.modules].sort((x, y) => x.order - y.order);
    let row = await docs.create(a, { name: req.body.name, libraryId: c.row.id, moduleKeys: mods.map((m) => m.key), lang: req.body.language });
    const free = [...row.doc.modules], ids = new Map<number, number>();
    for (const m of mods) { const i = free.findIndex((x) => x.key === m.key); if (i >= 0) ids.set(m.order, free.splice(i, 1)[0]!.id); }
    const ops = figmaOps(mods.filter((m) => ids.has(m.order)), ids);
    let applied: string[] = [], declined: Declined[] = [];
    if (ops.length) try { const w = await docs.write(a, row.id, { ops, saveVersion: row.saveVersion, reason: 'Imported from Figma' }); row = w.email; applied = w.applied; declined = w.declined; } catch (e) { if (!(e instanceof GalleyError) || !['GUARDRAIL_VIOLATION', 'LOCKED_CONTENT'].includes(e.code)) throw e; declined = (e.details as { declined: Declined[] }).declined; }
    return reply.code(201).send({ data: { email: { id: row.id, name: row.name, editUrl: `${env.WEB_URL}/emails/${row.id}`, save_version: row.saveVersion }, applied, declined: relabel(declined, ids), fixed: fixed.filter(Boolean) } });
  });
  app.post('/v1/figma/modules', { schema: { tags: fig, summary: 'Propose a module from a Figma component', description: 'Saves a draft. An admin publishes it.', body: z.object({ libraryId: z.string(), module: ModuleDef }) } }, async (req, reply) => {
    const a = await s.actor(req); authorize(a, 'email.edit', 'emails:write'); await loadLibrary(db, a, req.body.libraryId);
    if ((await latestModules(db, a.tenantId, [req.body.module.key])).length && !ROLE_PERMISSIONS[a.role].includes('module.manage')) throw new GalleyError('PERMISSION_DENIED', 'A module with that key exists. Only an admin can propose a new version of it.');
    // Raw markup can't arrive this way. Only an admin writes custom elements, in the module editor.
    if (elementsOf(req.body.module).some((e) => e.type === 'custom')) throw new GalleyError('VALIDATION', 'Custom elements are created in the module editor.');
    const m = await saveDraft(a, req.body.module);
    return reply.code(201).send({ data: { key: m.key, version: m.version, status: 'draft', editUrl: `${env.WEB_URL}/admin/modules/${m.key}` } });
  });
}
