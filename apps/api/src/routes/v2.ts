import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { BrandBook, Channel, elementsOf, enumerateVariants, findModule, setsIn, type Doc } from '@galley/ast';
import { bootstrapBrand, buildStarterModules, introduced, localizeDoc, proposeAbVariants, runVisionQa, tally, type VisionShot } from '@galley/ai';
import { CompileError, IMPORT_LIMITS, compileVariants, exportText, importHtmlModule, lastElementId, renderEmailText, renumber } from '@galley/compiler';
import { chatConnector, reviewConnector, sandboxConfig, testSendConnector, type ChatNotificationKind, type ConnectionConfig } from '@galley/connectors';
import { GalleyError, authorize, can, checkLinks, checkSenderDomain, inboxPreviewMeta, missingDisclaimers, moduleLifecycleIssues, planUpgrade, runQa, type Actor } from '@galley/governance';
import { PROFILES, captureVisualMetrics, getProfile, renderShots } from '@galley/renderer';
import { hashToken } from '../crypto.js';
import { t, type Db, type Tx } from '../db/index.js';
import { audit } from '../services/audit.js';
import { domainOf } from '../services/directory.js';
import { ClientOp, loadEmail, renderOptions } from '../services/documents.js';
import { loadLibrary, type LibraryContext } from '../services/library.js';
import { NOTIFICATION_EVENTS, dispatchNotification, notifyChannel } from '../services/notifications.js';
import { opHash, piecesOf, sealProposal } from '../services/proposals.js';
import { loadConnection, reaches, takesFrom, toConfig, upstream, type ConnectionRow } from '../services/release.js';
import { linkOpener } from '../services/link-opener.js';
import { asInSource } from '../services/translation.js';
import { currentReview } from '../services/reviews.js';
import { llmConfig, modelErrors } from '../services/settings.js';
import { readSite } from '../services/website.js';
import { sandboxAllowed } from '../services/sso.js';
import type { App, Services } from '../server.js';

const Id = z.object({ id: z.string() });
const BUDGET_MS = 90_000;
const aiRateLimit = { rateLimit: { max: 30, timeWindow: '10 minutes' } };
const guestRateLimit = { rateLimit: { max: 60, timeWindow: '1 minute' } };
const TEST_SEND_PROVIDERS = ['resend', 'postmark', 'smtp', 'mailgun'] as const;

const AbVersion = z.object({
  key: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(120),
  hypothesis: z.string().max(400).optional(),
  subject: z.string().max(255).optional(),
  preheader: z.string().max(255).optional(),
  ops: z.array(ClientOp).max(40).optional(),
}).strict();
const AbPlan = z.object({ baseline: z.number().min(0.001).max(0.9).describe('Share of people who click today. 0.03 is 3 in 100.'), lift: z.number().min(0.02).max(5).describe('Smallest improvement worth acting on. 0.2 is 20% more clicks.') }).strict();

const NotificationEventEnum = z.enum(NOTIFICATION_EVENTS);

export function v2Routes(app: App, s: Services) {
  const { d, docs } = s, { db, env } = d;

  const assetResolver = async (url: string) => {
    const id = url.startsWith(`${env.API_URL}/a/`) ? url.slice(env.API_URL.length + 3) : null;
    if (!id) return null;
    const [a] = await db.select().from(t.assets).where(eq(t.assets.id, id));
    if (!a) return null;
    const o = await d.storage.get(a.objectKey);
    return { body: o.body, contentType: a.mime };
  };

  // ---------- Plain text & Inbox preview ----------
  const emailTags = ['Emails and pages'];

  /** The parts of an email that its HTML doesn't show. Whoever approves the email approves these too. Links the platform fills in stay as tags. */
  const unseen = (doc: Doc, ctx: LibraryContext) => (doc.channel === 'email'
    ? { text_version: { text: exportText(doc, renderOptions(ctx, env.API_URL)), custom: !!doc.settings.plainTextOverride?.trim() }, gmail_annotation: doc.settings.gmailAnnotation ?? null }
    : { text_version: null, gmail_annotation: null });
  const plainText = (doc: Doc, ctx: LibraryContext) => { const { text_version: v, gmail_annotation } = unseen(doc, ctx); if (!v) throw new GalleyError('VALIDATION', 'Only emails have a text version.'); return { ...v, override: doc.settings.plainTextOverride ?? null, gmail_annotation }; };

  app.get('/v1/emails/:id/plain-text', { schema: { tags: emailTags, summary: 'Read the text version, the Gmail annotation and the inbox preview', params: Id } }, async (req) => {
    const { row, ctx } = await docs.read(await s.actor(req), req.params.id);
    return { data: { ...plainText(row.doc, ctx), inbox_preview: inboxPreviewMeta(row.doc.settings.subject, row.doc.settings.preheader, ctx.brand.name) } };
  });

  app.patch('/v1/emails/:id/plain-text', { schema: { tags: emailTags, summary: 'Write your own text version, or go back to the one Galley writes', params: Id, body: z.object({ plain_text: z.string().max(100_000).nullable().optional(), override: z.string().max(100_000).nullable().optional(), save_version: z.number().int().optional() }).strict() } }, async (req) => {
    const a = await s.actor(req);
    const nextVal = req.body.plain_text !== undefined ? req.body.plain_text : req.body.override;
    if (nextVal === undefined) throw new GalleyError('VALIDATION', 'Provide plain_text (string or null to reset to automatic).');
    const written = await docs.write(a, req.params.id, {
      ops: [{ op: 'set_settings', plainTextOverride: nextVal }],
      saveVersion: req.body.save_version,
      reason: nextVal === null ? 'Reset plain text to automatic' : 'Updated plain text override',
    });
    const ctx = await loadLibrary(db, a, written.email.libraryId);
    return { data: { ...plainText(written.email.doc, ctx), save_version: written.email.saveVersion, content_hash: written.email.contentHash } };
  });

  app.get('/v1/emails/:id/inbox-preview', { schema: { tags: emailTags, summary: 'Estimate how the subject and preheader look in an inbox', description: 'The cut-off points are typical lengths for each app, not measurements.', params: Id, querystring: z.object({ sender_name: z.string().max(120).optional() }) } }, async (req) => {
    const a = await s.actor(req);
    const { row, ctx } = await docs.read(a, req.params.id);
    return { data: inboxPreviewMeta(row.doc.settings.subject, row.doc.settings.preheader, req.query.sender_name || ctx.brand.name) };
  });

  // ---------- Send test email ----------
  /** Test emails go to people with an account here, or to addresses at the company's own sign-in domains. */
  const testRecipients = async (tenantId: string, typed: string[]): Promise<string[]> => {
    const to = [...new Set(typed.map((x) => x.toLowerCase()))];
    const [people, domains] = await Promise.all([
      db.select({ email: t.users.email }).from(t.users).where(and(eq(t.users.tenantId, tenantId), eq(t.users.disabled, false), inArray(sql`lower(${t.users.email})`, to))),
      db.select({ domain: t.ssoDomains.domain }).from(t.ssoDomains).where(eq(t.ssoDomains.tenantId, tenantId)).orderBy(asc(t.ssoDomains.domain)),
    ]);
    const known = new Set(people.map((u) => u.email.toLowerCase())), ours = domains.map((d) => d.domain.toLowerCase()), outside = to.filter((x) => !known.has(x) && !ours.includes(domainOf(x)));
    if (outside.length) throw new GalleyError('VALIDATION', `Test emails go only to people with a Galley account${ours.length ? ` and to addresses at ${ours.join(' or ')}` : ''}. Take out ${outside.join(', ')}.`, { outside, domains: ours });
    return to;
  };
  /** The connection chosen, or the first one this email's library may use. */
  const testConnection = async (a: Actor, libraryId: string, id?: string): Promise<{ cfg: ConnectionConfig; name: string; practice: boolean }> => {
    const from = (c: ConnectionRow) => String(c.settings.from ?? '').trim();
    let conn: ConnectionRow | undefined;
    if (id) {
      conn = await loadConnection(db, a.tenantId, id);
      if (!reaches(a, conn)) throw new GalleyError('NOT_FOUND', 'Connection not found.');
      if (!TEST_SEND_PROVIDERS.includes(conn.provider as (typeof TEST_SEND_PROVIDERS)[number])) throw new GalleyError('VALIDATION', `${conn.name} can’t send test emails.`);
      if (!takesFrom(conn, libraryId)) throw new GalleyError('VALIDATION', `${conn.name} is not connected to this library.`);
    } else {
      const mine = (await db.select().from(t.connections).where(and(eq(t.connections.tenantId, a.tenantId), inArray(t.connections.provider, [...TEST_SEND_PROVIDERS]), isNull(t.connections.disconnectedAt))).orderBy(asc(t.connections.createdAt))).filter((c) => takesFrom(c, libraryId));
      const inOrder = TEST_SEND_PROVIDERS.flatMap((p) => mine.filter((c) => c.provider === p));
      conn = inOrder.find(from) ?? inOrder[0];
      if (!conn && (sandboxAllowed(env) || env.NODE_ENV === 'test')) return { cfg: sandboxConfig('smtp', env.SANDBOX_URL), name: 'Practice mailbox', practice: true };
      if (!conn) throw new GalleyError('INVALID_STATE', 'Nothing connected to this library can send a test email. An admin can add a platform under Connections.');
    }
    if (!from(conn)) throw new GalleyError('INVALID_STATE', `${conn.name} has no From address, so it can’t send test emails. An admin can connect it again with one.`);
    return { cfg: toConfig(conn, env.SECRET_KEY), name: conn.name, practice: conn.sandbox };
  };
  app.post('/v1/emails/:id/send-test', { config: { rateLimit: { max: 20, timeWindow: '5 minutes' } }, schema: { tags: emailTags, summary: 'Send a test copy to colleagues', description: 'Goes only to people with an account here, or to addresses at the company’s own sign-in domains. It comes from the address set on the connection. `accepted` lists the addresses the provider took. That does not mean it was delivered.', params: Id, body: z.object({ to: z.array(z.email()).min(1).max(20), connection_id: z.string().optional(), variant_key: z.string().optional() }).strict() } }, async (req) => {
    const a = await s.actor(req);
    if (a.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'Test emails must be sent by a signed-in person in Galley.');
    authorize(a, 'email.edit');
    const { row, ctx } = await docs.read(a, req.params.id);
    if (row.channel !== 'email') throw new GalleyError('VALIDATION', 'Only emails can be test-sent.');
    const opt = renderOptions(ctx, env.API_URL, false), variants = compileVariants(row.doc, opt);
    const v = req.body.variant_key ? variants.find((x) => x.key === req.body.variant_key) : variants.at(-1);
    if (!v) throw new GalleyError('NOT_FOUND', 'That audience version does not exist.');
    const to = await testRecipients(a.tenantId, req.body.to), { cfg, name, practice } = await testConnection(a, row.libraryId, req.body.connection_id);
    const record = (action: string, more: object) => db.transaction((tx) => audit(tx, a, action, { type: 'email', id: row.id }, { provider: cfg.provider, connection: name, practice, recipients: to, variant: v.key, contentHash: row.contentHash, ...more }));

    let sent: Awaited<ReturnType<ReturnType<typeof testSendConnector>['sendTest']>>;
    try {
      sent = await testSendConnector(cfg).sendTest({ to, subject: `[Test] ${v.doc.settings.subject || row.name}`, html: v.html, text: renderEmailText(v.doc, opt) });
      if (!sent.accepted.length) throw new GalleyError('UPSTREAM', `${name} took none of these addresses.`);
    } catch (e) {
      // It may have gone out before the answer was lost, so the addresses are on record either way.
      const error = upstream(e);
      await record('email.test_failed', { error: error.message.slice(0, 300) });
      throw error;
    }
    await record('email.test_sent', { accepted: sent.accepted, messageId: sent.messageId });
    return { data: { message_id: sent.messageId, accepted: sent.accepted, provider: sent.provider, connection: name, practice, variant: v.key } };
  });

  // ---------- Live link checker ----------
  app.post('/v1/emails/:id/check-links', { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } }, schema: { tags: emailTags, summary: 'Open every link and picture once and say what answered', description: 'Each one is `works`, `broken` or `not_checked`, and `why` gives the reason. `not_checked` means nothing was learned, for example because the site turned an automated visitor away or your email platform fills the link in later. Only public https addresses are opened, on every redirect too.', params: Id, body: z.object({ variant_key: z.string().optional(), timeout_ms: z.number().int().min(500).max(15_000).default(6000) }).optional() } }, async (req) => {
    const a = await s.actor(req);
    const { row, ctx, variants } = await docs.compile(a, req.params.id, true);
    const v = req.body?.variant_key ? variants.find((x) => x.key === req.body!.variant_key) : variants.at(-1);
    if (!v) throw new GalleyError('NOT_FOUND', 'That audience version does not exist.');
    const requiredTracking = ctx.library.tracking.enabled ? ctx.library.tracking.params.filter((p) => p.required).map((p) => p.key) : [];
    // A module can name sites of its own, which the Brand Book's list then doesn't cover.
    const sites = [...ctx.brand.allowedDomains, ...v.doc.modules.flatMap(elementsOf).flatMap((e) => e.guardrails.allowedDomains ?? [])];
    const report = await checkLinks(v.html, { open: linkOpener(d), timeoutMs: req.body?.timeout_ms ?? 6000, requiredTracking, allowedDomains: sites });
    return { data: { summary: report.summary, links: report.results, checked_at: report.checkedAt, variant: v.key, variant_label: v.label, content_hash: row.contentHash } };
  });

  // ---------- Module updates ----------
  app.post('/v1/emails/:id/modules/:moduleId/upgrade', { schema: { tags: emailTags, summary: 'Preview or apply an update of one module to its latest version', description: 'Copy moves only to the slot it came from. Anything the new version does not allow is listed under `declined` and replaced with its own copy.', params: Id.extend({ moduleId: z.coerce.number().int() }), body: z.object({ apply: z.boolean().default(false), save_version: z.number().int().optional() }).optional() } }, async (req) => {
    const a = await s.actor(req), id = req.params.id, moduleId = req.params.moduleId;
    authorize(a, 'email.edit', 'emails:write');
    // The same plan as the edit below, so what a preview lists is what happens.
    const { row, ctx } = await docs.read(a, id), { diff, declined, upgraded } = planUpgrade(row.doc, moduleId, ctx);
    if (req.body?.apply !== true) return { data: { applied: false, diff, declined, upgraded } };
    const { email } = await docs.write(a, id, { ops: [{ op: 'update_module_version', moduleId }], saveVersion: req.body.save_version ?? row.saveVersion, reason: `Updated from v${diff.fromVersion} to v${diff.toVersion}` });
    return { data: { applied: true, diff, declined, upgraded, email: { id: email.id, name: email.name, status: email.status, save_version: email.saveVersion, content_hash: email.contentHash, doc: email.doc } } };
  });

  // ---------- A/B Tests ----------
  const abTags = ['A/B testing'];
  const abId = Id.extend({ testId: z.string() }), experiments = s.experiments, Focus = z.enum(['subject', 'preheader', 'headline', 'cta', 'mixed']);
  app.get('/v1/emails/:id/ab-tests', { schema: { tags: abTags, summary: 'List an email’s A/B tests, with what the results show so far', params: Id } }, async (req) => ({ data: await experiments.list(await s.actor(req), req.params.id) }));
  app.post('/v1/emails/:id/ab-tests', { schema: { tags: abTags, summary: 'Create an A/B test. Every version is checked against the brand rules', params: Id, body: z.object({ name: z.string().trim().min(1).max(200), focus: Focus, variants: z.array(AbVersion).min(2).max(6).describe('The first one is the control.'), plan: AbPlan.optional() }).strict() } }, async (req, reply) => reply.code(201).send({ data: await experiments.create(await s.actor(req), req.params.id, req.body) }));
  app.patch('/v1/emails/:id/ab-tests/:testId', { schema: { tags: abTags, summary: 'Rename an A/B test, change its versions before results arrive, or choose the winner', params: abId, body: z.object({ name: z.string().trim().min(1).max(200), status: z.enum(['draft', 'running', 'completed']), variants: z.array(AbVersion).min(2).max(6), plan: AbPlan, winner_key: z.string().nullable() }).partial().strict() } }, async (req) => {
    const { winner_key, ...rest } = req.body;
    return { data: await experiments.update(await s.actor(req), req.params.id, req.params.testId, { ...rest, ...(winner_key !== undefined ? { winnerKey: winner_key } : {}) }) };
  });
  app.post('/v1/emails/:id/ab-tests/:testId/sync-metrics', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { tags: abTags, summary: 'Get each version’s results from the platform that sent it', params: abId, body: z.object({ connection_id: z.string().optional(), external_ids: z.record(z.string(), z.string().max(200)).optional().describe('The message ID on that platform for each version key.') }).strict().nullish() } }, async (req) => ({ data: await experiments.pull(await s.actor(req), req.params.id, req.params.testId, { ...(req.body?.connection_id ? { connectionId: req.body.connection_id } : {}), ...(req.body?.external_ids ? { externalIds: req.body.external_ids } : {}) }) }));
  app.post('/v1/emails/:id/ab-tests/:testId/use', { schema: { tags: abTags, summary: 'Put the winning version’s words into the email', params: abId, body: z.object({ save_version: z.number().int().optional() }).strict().nullish() } }, async (req) => {
    const r = await experiments.use(await s.actor(req), req.params.id, req.params.testId, req.body?.save_version);
    return { data: { save_version: r.email.saveVersion, applied: r.applied, declined: r.declined } };
  });

  // ---------- AI Localize, A/B Variants, Vision QA ----------
  const aiTags = ['AI suggestions'];
  const qaIssues = (ctx: LibraryContext) => (doc: Doc) => runQa(compileVariants(doc, renderOptions(ctx, env.API_URL, true)), ctx).issues;

  app.post('/v1/emails/:id/ai/localize', { config: aiRateLimit, schema: { tags: aiTags, summary: 'Suggest a translation, with length and glossary checks', params: Id, body: z.object({ target_lang: z.string().trim().min(2).max(20), save_version: z.number().int().optional(), glossary: z.array(z.object({ source: z.string().trim().min(1).max(120), target: z.string().trim().min(1).max(120) }).strict()).max(100).optional(), preview_variant: z.string().max(500).optional() }).strict() } }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'email.edit', 'emails:write');
    const { row, ctx } = await docs.read(a, req.params.id);
    if (row.channel === 'signature') throw new GalleyError('VALIDATION', 'AI does not write signatures.');
    if (row.status === 'deployed') throw new GalleyError('INVALID_STATE', 'Deployed emails cannot be edited. Copy it and edit the copy.');
    // A translation is its own document. Writing one language into another's document would replace the original for everyone.
    const to = req.body.target_lang, same = to.toLowerCase() === row.lang.toLowerCase();
    if (!same || !row.sourceId) {
      const [made] = same ? [] : await db.select({ id: t.emails.id }).from(t.emails).where(and(eq(t.emails.tenantId, a.tenantId), eq(t.emails.sourceId, row.sourceId ?? row.id), eq(sql`lower(${t.emails.lang})`, to.toLowerCase()), eq(t.emails.archived, false)));
      throw new GalleyError('VALIDATION', same ? 'This is the original. Create a linked translation, and AI writes into that.' : `This version is in ${row.lang}, so AI can't write ${to} into it. ${made ? `Open the linked ${to} version.` : `Create a linked ${to} translation first.`}`, { lang: row.lang, ...(made ? { emailId: made.id } : {}) });
    }
    if (req.body.save_version !== undefined && row.saveVersion !== req.body.save_version) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Read it again first.', { yours: req.body.save_version, current: row.saveVersion });
    const cfg = await llmConfig(d, a.tenantId), [src] = await db.select({ lang: t.emails.lang }).from(t.emails).where(and(eq(t.emails.id, row.sourceId), eq(t.emails.tenantId, a.tenantId)));
    // The document already carries the language it is becoming, and the writer needs the one its copy came from.
    const p = await modelErrors(() => localizeDoc(cfg, { ...row.doc, lang: src?.lang ?? row.lang }, ctx, {
      targetLang: row.lang,
      ...(req.body.glossary ? { glossary: req.body.glossary } : {}),
      tryOp: docs.trial(a, row, ctx),
      signal: AbortSignal.timeout(BUDGET_MS),
    }));
    const changes = p.changes.map((c) => ({ ...c, op: ClientOp.parse(c.op) }));
    const at = new Map(changes.map((c, i) => [c.id, i]));
    const qa = qaIssues(ctx), before = qa(row.doc), after = qa(p.doc);
    const variants = req.body.preview_variant === undefined ? [] : compileVariants(p.doc, renderOptions(ctx, env.API_URL));
    const shown = variants.find((v) => v.key === req.body.preview_variant);
    if (req.body.preview_variant !== undefined && !shown) throw new GalleyError('NOT_FOUND', 'That audience version does not exist in the result.');
    const seal = changes.length
      ? sealProposal(env.SECRET_KEY, {
          tenant: a.tenantId,
          user: a.userId,
          email: row.id,
          saveVersion: row.saveVersion,
          kind: 'localize',
          provider: p.writer.provider,
          model: p.writer.model,
          ops: changes.map((c) => ({ hash: opHash(c.op), requires: c.requires.map((r) => at.get(r)!) })),
        })
      : null;
    await db.transaction((tx) => audit(tx, a, 'ai.proposed', { type: 'email', id: row.id }, {
      proposal: seal?.sealed.id ?? null,
      kind: 'localize',
      targetLang: p.targetLang,
      provider: p.writer.provider,
      model: p.writer.model,
      saveVersion: row.saveVersion,
      changes: changes.map((c) => c.target.label).slice(0, 200),
      pieces: [...new Set(changes.flatMap((c) => piecesOf(c.op)))],
      expansionFlags: p.expansionFlags.length,
    }));
    return {
      data: {
        proposal: seal?.token ?? null,
        expires_at: seal ? new Date(seal.sealed.expires).toISOString() : null,
        save_version: row.saveVersion,
        source_lang: p.sourceLang,
        target_lang: p.targetLang,
        writer: p.writer,
        changes,
        // The rest rewrite what someone already translated, so they are worth a second look.
        untranslated: changes.filter((c) => !row.sourceDoc || asInSource(row.doc, row.sourceDoc, c.target)).map((c) => c.id),
        refused: p.refused,
        cannot: p.cannot,
        rounds: p.rounds,
        doc: p.doc,
        expansion_flags: p.expansionFlags,
        glossary_checks: p.glossaryChecks,
        disclaimer_review: p.disclaimerReview,
        quality: { before: tally(before), after: tally(after), introduced: introduced(row.doc, before, after) },
        ...(shown ? { preview: { variant: shown.key, label: shown.label, html: shown.html } } : {}),
      },
    };
  });

  app.post('/v1/emails/:id/ai/ab-variants', { config: aiRateLimit, schema: { tags: aiTags, summary: 'Suggest versions of copy for an A/B test', params: Id, body: z.object({ focus: z.enum(['subject', 'preheader', 'headline', 'cta', 'all']).default('subject'), count: z.number().int().min(2).max(4).default(3), goal: z.string().max(300).optional(), save_version: z.number().int().optional() }).strict() } }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'email.edit', 'emails:write');
    const { row, ctx } = await docs.read(a, req.params.id);
    if (row.channel === 'signature') throw new GalleyError('VALIDATION', 'AI does not write signatures.');
    if (row.status === 'deployed') throw new GalleyError('INVALID_STATE', 'Deployed emails cannot be edited. Copy it and edit the copy.');
    if (req.body.save_version !== undefined && row.saveVersion !== req.body.save_version) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Read it again first.', { yours: req.body.save_version, current: row.saveVersion });
    const cfg = await llmConfig(d, a.tenantId);
    const res = await modelErrors(() => proposeAbVariants(cfg, row.doc, ctx, {
      focus: req.body.focus,
      count: req.body.count,
      ...(req.body.goal ? { goal: req.body.goal } : {}),
      ...(row.brief ? { brief: row.brief } : {}),
      tryOp: docs.trial(a, row, ctx),
      signal: AbortSignal.timeout(BUDGET_MS),
    }));
    // `pieces` is how a later save recognizes these words as AI's, whether or not the request says so.
    await db.transaction((tx) => audit(tx, a, 'ai.proposed', { type: 'email', id: row.id }, {
      proposal: randomUUID(),
      kind: 'ab_test',
      focus: res.focus,
      provider: res.writer.provider,
      model: res.writer.model,
      saveVersion: row.saveVersion,
      changes: res.variants.map((v) => v.label),
      pieces: [...new Set(res.variants.flatMap((v) => piecesOf(ClientOp.parse(v.op))))],
      refused: res.refused.length,
    }));
    return { data: res };
  });

  app.post('/v1/emails/:id/ai/vision-qa', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } }, schema: { tags: aiTags, summary: 'Run advisory visual QA across desktop, mobile and dark mode renders', params: Id, body: z.object({ variant_key: z.string().optional(), profiles: z.array(z.string()).min(1).max(6).optional() }).optional() } }, async (req) => {
    const a = await s.actor(req);
    authorize(a, can(a.role, 'email.edit') ? 'email.edit' : 'comment.write', 'emails:read');
    const { row, ctx } = await docs.read(a, req.params.id);
    const variants = compileVariants(row.doc, renderOptions(ctx, env.API_URL, true));
    const v = req.body?.variant_key ? variants.find((x) => x.key === req.body!.variant_key) : variants.at(-1);
    if (!v) throw new GalleyError('NOT_FOUND', 'That audience version does not exist.');
    const profileIds = [...new Set(req.body?.profiles?.length ? req.body.profiles : ['gmail-web', 'apple-mail-ios', 'apple-mail-ios-dark'])];
    const badProfile = profileIds.find((p) => !PROFILES.some((x) => x.id === p));
    if (badProfile) throw new GalleyError('VALIDATION', `Unknown client profile "${badProfile}".`, { profiles: PROFILES.map((p) => p.id) });

    const rendered = await renderShots(v.html, { profileIds, assetResolver });
    const shots: VisionShot[] = await Promise.all(rendered.map(async (shot) => {
      const prof = getProfile(shot.profileId);
      const m = await captureVisualMetrics(v.html, { profileId: shot.profileId, assetResolver });
      const minContrast = m.contrastIssues.length ? Math.min(...m.contrastIssues.map((c) => c.ratio)) : undefined;
      return {
        profileId: prof.id,
        label: prof.label,
        theme: prof.dark === 'author' ? 'dark' : 'light',
        viewport: prof.viewport,
        png: shot.png,
        metrics: {
          horizontalOverflow: m.hasHorizontalOverflow,
          wrappedButtons: m.buttonIssues.map((b) => b.text),
          brokenImages: m.brokenImages.length,
          ...(minContrast !== undefined ? { minContrast } : {}),
        },
      };
    }));

    const cfg = await llmConfig(d, a.tenantId);
    const res = await modelErrors(() => runVisionQa(cfg, { shots, brand: ctx.brand, signal: AbortSignal.timeout(BUDGET_MS) }));
    await db.transaction((tx) => audit(tx, a, 'ai.vision_qa', { type: 'email', id: row.id }, {
      profiles: profileIds,
      score: res.score,
      findings: res.findings.length,
      provider: res.writer.provider,
      model: res.writer.model,
      ...(res.unreviewed ? { unreviewed: res.unreviewed } : {}),
    }));
    return { data: { advisory: true as const, score: res.score, summary: res.summary, findings: res.findings, writer: res.writer, ...(res.unreviewed ? { unreviewed: res.unreviewed } : {}) } };
  });

  // ---------- Brand setup from a website, emails or guidelines ----------
  const libTags = ['Libraries and brand'];
  /** Starter modules get keys that nobody uses yet, so a new brand never replaces another brand's module, or a draft someone is working on. */
  const starterKeys = async (q: Db | Tx, tenantId: string, keys: string[], brand: string, prefix?: string): Promise<string[]> => {
    const used = new Set((await q.selectDistinct({ key: t.modules.key }).from(t.modules).where(eq(t.modules.tenantId, tenantId))).map((m) => m.key));
    const under = (p: string) => keys.map((k) => (p ? `${p}_${k}` : k)), taken = (p: string) => under(p).find((k) => used.has(k));
    if (prefix) { const clash = taken(prefix); if (clash) throw new GalleyError('VALIDATION', `There is already a module called "${clash}". Choose another prefix.`); return under(prefix); }
    const name = brand.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'brand';
    for (let n = 0; ; n++) { const p = ['', name][n] ?? `${name}_${n}`; if (!taken(p)) return under(p); }
  };
  app.post('/v1/brand-books/bootstrap', { config: aiRateLimit, schema: { tags: libTags, summary: 'Propose a Brand Book and starter modules from a website, emails or guidelines', description: '`origins` says where each value came from, and `sources` what each source gave. With `apply`, send the preview a person checked as `reviewed` to save exactly that. Without it, the sources are read again and the model is asked again.', body: z.object({ name: z.string().trim().min(1).max(80).optional(), website_url: z.url().max(1000).optional(), website_html: z.string().max(1_000_000).optional(), past_emails: z.array(z.object({ name: z.string().max(120), html: z.string().max(500_000) }).strict()).max(5).optional(), guideline_text: z.string().max(100_000).optional(), apply: z.boolean().default(false), reviewed: z.object({ brand: BrandBook, rationales: z.partialRecord(z.enum(['header', 'hero', 'body_letter', 'callout_cta', 'legal_footer']), z.string().max(300)).optional() }).strict().optional(), module_prefix: z.string().regex(/^[a-z0-9_]{1,20}$/).optional() }).strict() } }, async (req, reply) => {
    const a = await s.actor(req), b = req.body;
    if (b.apply) authorize(a, 'brand.manage');
    else authorize(a, 'library.read', 'libraries:read');

    // What a person checked is what gets saved. The modules are rebuilt here from the brand, so nothing but Galley's own layouts can come in this way.
    const checked = b.apply && b.reviewed ? { brand: b.reviewed.brand, modules: buildStarterModules(b.reviewed.brand, b.reviewed.rationales) } : null;
    const propose = async () => {
      const site = !b.website_html && b.website_url ? await readSite(b.website_url) : null;
      const websiteHtml = b.website_html ?? (site && 'html' in site ? site.html : undefined);
      const cfg = await llmConfig(d, a.tenantId);
      return modelErrors(() => bootstrapBrand(cfg, {
        ...(b.name ? { name: b.name } : {}),
        ...(b.website_url ? { websiteUrl: b.website_url } : {}),
        ...(websiteHtml ? { websiteHtml } : {}),
        ...(site && 'html' in site ? { pageUrl: site.url } : {}),
        ...(site && 'problem' in site ? { websiteProblem: site.problem } : {}),
        ...(b.past_emails ? { pastEmails: b.past_emails } : {}),
        ...(b.guideline_text ? { guidelineText: b.guideline_text } : {}),
        signal: AbortSignal.timeout(BUDGET_MS),
      }));
    };
    const proposal = checked ? null : await propose(), result = checked ?? proposal!;
    const about = proposal ? {
      summary: {
        brand_name: proposal.brand.name,
        colors: proposal.brand.palette.length,
        modules: proposal.modules.length,
        domains: proposal.brand.allowedDomains.length,
        disclaimers: proposal.brand.disclaimers.length,
        notes: proposal.notes,
      },
      origins: proposal.origins,
      sources: proposal.sources,
      signals: proposal.signals,
      writer: proposal.writer,
    } : {};

    if (!b.apply) return { data: { brand: result.brand, modules: result.modules, module_keys: await starterKeys(db, a.tenantId, result.modules.map((m) => m.key), result.brand.name, b.module_prefix), ...about } };

    const applied = await db.transaction(async (tx) => {
      const [book] = await tx.insert(t.brandBooks).values({ tenantId: a.tenantId, name: result.brand.name, data: result.brand }).returning();
      const savedKeys = await starterKeys(tx, a.tenantId, result.modules.map((m) => m.key), result.brand.name, b.module_prefix);
      await tx.insert(t.modules).values(result.modules.map((m, n) => ({ tenantId: a.tenantId, key: savedKeys[n]!, version: 1, status: 'draft' as const, def: { ...m, key: savedKeys[n]!, version: 1 }, createdBy: a.userId })));
      await audit(tx, a, 'brand.bootstrapped', { type: 'brand_book', id: book!.id }, { name: book!.name, modules: savedKeys, reviewed: !!checked });
      return { brand_book_id: book!.id, module_keys: savedKeys };
    });

    return reply.code(201).send({ data: { brand: result.brand, modules: result.modules, ...about, applied } });
  });

  // ---------- HTML / MJML Module Import ----------
  const modTags = ['Modules and segments'];
  app.post('/v1/modules/import', { schema: { tags: modTags, summary: 'Import raw HTML or MJML into a governed Galley module definition', body: z.object({ html: z.string().min(1).max(IMPORT_LIMITS.chars), key: z.string().min(1).max(80), name: z.string().min(1).max(120), category: z.string().max(60).optional(), role: z.enum(['header', 'content', 'footer']).optional(), channels: z.array(Channel).min(1).optional(), save: z.boolean().default(false) }).strict() } }, async (req, reply) => {
    const a = await s.actor(req), b = req.body;
    if (b.save) authorize(a, 'module.manage');
    else {
      // A connected assistant may look but never save, and only for someone who manages modules.
      authorize(a, 'library.read', 'libraries:read');
      if (!can(a.role, 'module.manage')) throw new GalleyError('PERMISSION_DENIED', `Your role (${a.role}) does not have the "module.manage" permission.`, { permission: 'module.manage', role: a.role });
    }

    let made: ReturnType<typeof importHtmlModule>;
    try {
      made = importHtmlModule({
        html: b.html,
        key: b.key,
        name: b.name,
        ...(b.category ? { category: b.category } : {}),
        ...(b.role ? { role: b.role } : {}),
        ...(b.channels ? { channels: b.channels } : {}),
      });
    } catch (e) { if (e instanceof CompileError) throw new GalleyError('VALIDATION', e.message); throw e; }
    const { def, warnings } = made;

    if (!b.save) {
      const [last] = await db.select({ version: t.modules.version, status: t.modules.status, name: sql<string>`${t.modules.def}->>'name'` }).from(t.modules).where(and(eq(t.modules.tenantId, a.tenantId), eq(t.modules.key, def.key))).orderBy(desc(t.modules.version)).limit(1);
      const over = !last ? [] : [last.status === 'draft' ? `Saving replaces the unpublished draft of ${last.name}. Use another key to keep it.` : `Saving adds version ${last.version + 1} of ${last.name}, which is already published. Use another key for a separate module.`];
      return { data: { def, warnings: [...over, ...warnings], saved: false } };
    }

    const savedDef = await db.transaction(async (tx) => {
      const rows = await tx.select().from(t.modules).where(and(eq(t.modules.tenantId, a.tenantId), eq(t.modules.key, def.key))).orderBy(desc(t.modules.version)).for('update');
      const draft = rows.find((r) => r.status === 'draft');
      const version = draft?.version ?? (rows[0]?.version ?? 0) + 1;
      const next = { ...renumber(def, Math.max(0, ...rows.filter((r) => r.status !== 'draft').map((r) => lastElementId(r.def)))), version };
      if (draft) await tx.update(t.modules).set({ def: next, createdBy: a.userId }).where(eq(t.modules.id, draft.id));
      else await tx.insert(t.modules).values({ tenantId: a.tenantId, key: next.key, version, status: 'draft', def: next, createdBy: a.userId });
      await audit(tx, a, 'module.imported', { type: 'module', id: next.key }, { version, name: next.name, warnings: warnings.length });
      return next;
    });
    return reply.code(201).send({ data: { def: savedDef, warnings, saved: true } });
  });

  // ---------- Deliverability Domain Auth ----------
  app.get('/v1/deliverability/domain', { schema: { tags: emailTags, summary: 'Read a domain’s SPF, DKIM, DMARC and BIMI records', description: 'Says what each record contains, what is wrong with it and what was not looked at. `none` means DNS answered that there is no record. `not_looked_up` means DNS did not answer. Nothing is sent, so this does not show whether mail is delivered.', querystring: z.object({ domain: z.string().trim().min(3).max(253), selectors: z.string().max(300).optional() }) } }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'email.read', 'emails:read');
    const clean = req.query.domain.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0] ?? '';
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(clean)) throw new GalleyError('VALIDATION', 'Enter a valid domain name such as acme.example.');
    const dkimSelectors = req.query.selectors?.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 12), odd = dkimSelectors?.find((x) => !/^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/i.test(x));
    if (odd) throw new GalleyError('VALIDATION', `“${odd}” isn’t a DKIM selector. It is a short name such as selector1.`);
    const report = await checkSenderDomain(clean, { resolveTxt: d.net?.resolveTxt, ...(dkimSelectors?.length ? { dkimSelectors } : {}) });
    return { data: report };
  });

  // ---------- Governance Blast Radius ----------
  app.get('/v1/governance/blast-radius', { schema: { tags: libTags, summary: 'Find work on older modules, or without a required disclaimer', description: 'Compares every email, page and signature you can see that is not archived with the latest published modules, and every email and page with the disclaimers its Brand Book requires. `module_key` compares one module only, and `disclaimer_key` one disclaimer only. A key that does not exist is refused. `compared` says what was looked at, and `not_checked` lists anything that could not be read.', querystring: z.object({ library_id: z.string().optional(), module_key: z.string().optional(), disclaimer_key: z.string().optional() }) } }, async (req) => {
    const a = await s.actor(req), { library_id, module_key, disclaimer_key } = req.query;
    authorize(a, 'library.read', 'libraries:read');
    const libs = (await db.select().from(t.libraries).where(eq(t.libraries.tenantId, a.tenantId))).filter((l) => (!a.libraryIds.length || a.libraryIds.includes(l.id)) && (!library_id || l.id === library_id || l.key === library_id));
    if (library_id && !libs.length) throw new GalleyError('NOT_FOUND', `There is no library with the id or key "${library_id}".`);
    if (module_key && !(await db.select({ id: t.modules.id }).from(t.modules).where(and(eq(t.modules.tenantId, a.tenantId), eq(t.modules.key, module_key))).limit(1)).length) throw new GalleyError('NOT_FOUND', `There is no module with the key "${module_key}".`);
    const ctxs = new Map<string, LibraryContext>(); for (const l of libs) ctxs.set(l.id, await loadLibrary(db, a, l.id));
    const named = [...ctxs.values()].flatMap((c) => c.brand.disclaimers).filter((x) => !disclaimer_key || x.key === disclaimer_key);
    if (disclaimer_key && !named.length) throw new GalleyError('NOT_FOUND', `There is no disclaimer with the key "${disclaimer_key}" in ${library_id ? 'that library’s Brand Book' : 'your Brand Books'}.`);
    if (disclaimer_key && !named.some((x) => x.required)) throw new GalleyError('VALIDATION', `The "${disclaimer_key}" disclaimer isn’t required, so nothing has to carry it.`);
    // Naming one kind of thing asks about that kind only. Naming neither, or both, asks about both.
    const modules = !!module_key || !disclaimer_key, keys = !module_key || disclaimer_key ? [...new Set(named.filter((x) => x.required).map((x) => x.key))] : [];

    const rows = ctxs.size ? await db.select().from(t.emails).where(and(eq(t.emails.tenantId, a.tenantId), eq(t.emails.archived, false), inArray(t.emails.libraryId, [...ctxs.keys()]))).orderBy(desc(t.emails.updatedAt)) : [];
    const brief = (r: typeof t.emails.$inferSelect) => ({ id: r.id, name: r.name, status: r.status, library_id: r.libraryId }), signature = (r: typeof t.emails.$inferSelect) => r.channel === 'signature';
    type Issue = ReturnType<typeof moduleLifecycleIssues>[number] & { key: string };
    const outdated_campaigns: (ReturnType<typeof brief> & { channel: string; issues: Issue[] })[] = [], missing_disclaimer_campaigns: (ReturnType<typeof brief> & { channel: string; missing_disclaimers: string[] })[] = [], affected_signatures: (ReturnType<typeof brief> & { issues: Issue[] })[] = [], not_checked: (ReturnType<typeof brief> & { channel: string })[] = [], affected = new Set<string>(), uses = { campaigns: 0, signatures: 0 };
    for (const [i, r] of rows.entries()) {
      // Rendering is quick but not free, so other requests get a turn on a long list.
      if (i % 20 === 19) await new Promise((done) => setImmediate(done));
      const ctx = ctxs.get(r.libraryId)!, brand = { disclaimers: ctx.brand.disclaimers.filter((x) => keys.includes(x.key)) };
      try {
        const issues = modules ? moduleLifecycleIssues(r.doc, ctx).map((x) => ({ ...x, key: findModule(r.doc, x.moduleId)!.key })).filter((x) => !module_key || x.key === module_key) : [];
        // Signatures carry legal text by country, so the Brand Book's disclaimers are not required of them.
        const missing = keys.length && !signature(r) ? [...new Set(compileVariants(r.doc, renderOptions(ctx, env.API_URL)).flatMap((v) => missingDisclaimers(v.html, brand)))] : [];
        if (module_key && r.doc.modules.some((m) => m.key === module_key)) uses[signature(r) ? 'signatures' : 'campaigns']++;
        if (issues.length) { if (signature(r)) affected_signatures.push({ ...brief(r), issues }); else outdated_campaigns.push({ ...brief(r), channel: r.channel, issues }); }
        if (missing.length) missing_disclaimer_campaigns.push({ ...brief(r), channel: r.channel, missing_disclaimers: missing });
        if (issues.length || missing.length) affected.add(r.id);
      } catch { not_checked.push({ ...brief(r), channel: r.channel }); }
    }
    const read = rows.filter((r) => !not_checked.some((x) => x.id === r.id)), signatures = read.filter(signature).length;
    return { data: { compared: { libraries: libs.map((l) => l.name), campaigns: read.length - signatures, signatures, modules, disclaimers: keys, ...(module_key ? { uses } : {}) }, outdated_campaigns, missing_disclaimer_campaigns, affected_signatures, not_checked, total_affected: affected.size } };
  });

  // ---------- Unified External Review (Veeva filing + Zero-Login Guest Review Links) ----------
  const rvTags = ['Review'];
  const filedVeeva = async (emailId: string) =>
    (await db.select({ d: t.deployments, name: t.connections.name, provider: t.connections.provider, gone: t.connections.disconnectedAt }).from(t.deployments).innerJoin(t.connections, eq(t.connections.id, t.deployments.connectionId)).where(and(eq(t.deployments.emailId, emailId), eq(t.connections.provider, 'veeva'))).orderBy(desc(t.deployments.createdAt)).limit(1))[0];

  const linkView = (l: typeof t.externalReviewLinks.$inferSelect) => ({
    id: l.id,
    email_id: l.emailId,
    reviewer_name: l.reviewerName,
    reviewer_email: l.reviewerEmail,
    stage_key: l.stageKey,
    can_comment: l.canComment,
    can_approve: l.canApprove,
    expires_at: l.expiresAt,
    revoked_at: l.revokedAt,
    decided_at: l.decidedAt,
    created_at: l.createdAt,
    active: !l.revokedAt && l.expiresAt > new Date(),
  });

  app.post('/v1/emails/:id/external-review', { schema: { tags: rvTags, summary: 'Create a zero-login external review link, or file the stacked PDF with an external review system', params: Id, body: z.object({ connection_id: z.string().optional(), reviewer_name: z.string().trim().min(1).max(120).optional(), reviewer_email: z.email().optional(), stage_key: z.string().max(60).nullable().optional(), can_comment: z.boolean().default(true), can_approve: z.boolean().default(false), expires_in_days: z.number().int().min(1).max(90).default(14) }).strict() } }, async (req, reply) => {
    const a = await s.actor(req), b = req.body;
    // Branch 1: Legacy / Veeva stacked PDF filing
    if (b.connection_id) {
      authorize(a, 'review.request');
      const row = await loadEmail(db, a, req.params.id), conn = await loadConnection(db, a.tenantId, b.connection_id);
      if (conn.provider !== 'veeva') throw new GalleyError('VALIDATION', `${conn.name} does not receive proofs.`);
      const [pdf] = await db.select().from(t.renders).where(and(eq(t.renders.emailId, row.id), eq(t.renders.kind, 'pdf'), eq(t.renders.status, 'done'), eq(t.renders.contentHash, row.contentHash))).orderBy(desc(t.renders.createdAt)).limit(1);
      if (!pdf?.objectKey) throw new GalleyError('INVALID_STATE', 'Create a stacked PDF of the current version first.');
      const file = (await s.d.storage.get(pdf.objectKey)).body;
      let r: Awaited<ReturnType<ReturnType<typeof reviewConnector>['submit']>>;
      try { r = await reviewConnector(toConfig(conn, env.SECRET_KEY)).submit({ name: `${row.name} v${row.saveVersion}`, pdf: file }); } catch (e) { throw upstream(e); }
      return db.transaction(async (tx) => {
        const [dep] = await tx.insert(t.deployments).values({ tenantId: a.tenantId, emailId: row.id, connectionId: conn.id, contentHash: row.contentHash, externalId: r.externalId, status: 'done', detail: { kind: 'external_review' }, createdBy: a.userId }).returning();
        await audit(tx, a, 'review.filed_externally', { type: 'email', id: row.id }, { connection: conn.name, externalId: r.externalId, contentHash: row.contentHash });
        return { data: dep };
      });
    }

    // Branch 2: Zero-login guest review link
    if (!b.reviewer_name || !b.reviewer_email) throw new GalleyError('VALIDATION', 'Provide reviewer_name and reviewer_email.');
    const { link, token } = await s.reviews.inviteGuest(a, req.params.id, { name: b.reviewer_name, email: b.reviewer_email, stageKey: b.stage_key ?? null, canComment: b.can_comment, canApprove: b.can_approve, days: b.expires_in_days });
    return reply.code(201).send({
      data: {
        ...linkView(link),
        review_url: `${env.WEB_URL}/review-guest/${token}`,
        token,
      },
    });
  });

  app.get('/v1/emails/:id/external-review', { schema: { tags: rvTags, summary: 'List external review links and/or outside review system status', params: Id, querystring: z.object({ type: z.enum(['links', 'system']).optional() }) } }, async (req) => {
    const a = await s.actor(req);
    authorize(a, 'email.read', 'emails:read');
    const row = await loadEmail(db, a, req.params.id);
    const rows = await db.select().from(t.externalReviewLinks).where(and(eq(t.externalReviewLinks.emailId, row.id), eq(t.externalReviewLinks.tenantId, a.tenantId))).orderBy(desc(t.externalReviewLinks.createdAt)), open = rows.length ? await currentReview(db, row.id) : null;
    const links = await Promise.all(rows.map(async (l) => { const at = await s.reviews.guestStanding(db, l, row, open); return { ...linkView(l), standing: at.state, signs_for: at.state === 'comment_only' ? null : at.host?.name ?? null }; }));
    if (req.query.type === 'links') return { data: links };

    const f = await filedVeeva(row.id);
    if (f?.d.externalId) {
      if (f.gone) return { data: { connection: f.name, external_id: f.d.externalId, current: f.d.contentHash === row.contentHash, state: 'Connection removed', approved: false, links }, links };
      try {
        const status = await reviewConnector(toConfig(await loadConnection(db, a.tenantId, f.d.connectionId), env.SECRET_KEY)).status(f.d.externalId);
        return { data: { connection: f.name, external_id: f.d.externalId, current: f.d.contentHash === row.contentHash, ...status, links }, links };
      } catch (e) { throw upstream(e); }
    }
    if (req.query.type === 'system') return { data: null, links };
    return { data: links.length ? links : null, links };
  });

  app.delete('/v1/emails/:id/external-review/:linkId', { schema: { tags: rvTags, summary: 'Revoke an external review link', params: Id.extend({ linkId: z.string() }) } }, async (req) => {
    const a = await s.actor(req);
    if (a.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'External review links must be managed by a signed-in person in Galley.');
    if (!can(a.role, 'email.edit') && !can(a.role, 'review.decide')) throw new GalleyError('PERMISSION_DENIED', 'Your role cannot revoke external review links.');
    const row = await loadEmail(db, a, req.params.id);
    await db.transaction(async (tx) => {
      const [revoked] = await tx.update(t.externalReviewLinks).set({ revokedAt: new Date() }).where(and(eq(t.externalReviewLinks.id, req.params.linkId), eq(t.externalReviewLinks.emailId, row.id), eq(t.externalReviewLinks.tenantId, a.tenantId), isNull(t.externalReviewLinks.revokedAt))).returning();
      if (!revoked) throw new GalleyError('NOT_FOUND', 'External review link not found.');
      await audit(tx, a, 'review.external_link_revoked', { type: 'email', id: row.id }, { linkId: revoked.id });
    });
    return { ok: true };
  });

  // Public guest review endpoints
  const guestId = (link: { id: string }) => `ext:${link.id}`;
  const resolveGuest = async (token: string) => {
    const [link] = await db.select().from(t.externalReviewLinks).where(and(eq(t.externalReviewLinks.tokenHash, hashToken(token)), isNull(t.externalReviewLinks.revokedAt), gt(t.externalReviewLinks.expiresAt, new Date())));
    if (!link) throw new GalleyError('NOT_FOUND', 'This review link is invalid, expired, or has been revoked.');
    const [email] = await db.select().from(t.emails).where(and(eq(t.emails.id, link.emailId), eq(t.emails.tenantId, link.tenantId), eq(t.emails.archived, false)));
    if (!email) throw new GalleyError('NOT_FOUND', 'This review link is no longer available.');
    const ctx = await loadLibrary(db, { tenantId: link.tenantId }, email.libraryId);
    return { link, email, ctx };
  };

  const TokenParam = z.object({ token: z.string().min(10).max(200) });

  app.get('/v1/ext-review/:token', { config: guestRateLimit, schema: { tags: rvTags, summary: 'View an email via a zero-login external review link', params: TokenParam } }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const { link, email, ctx } = await resolveGuest(req.params.token), [company] = await db.select({ name: t.tenants.name }).from(t.tenants).where(eq(t.tenants.id, link.tenantId));
    // The markers are what let a note be pinned to a part of the page.
    const variants = compileVariants(email.doc, renderOptions(ctx, env.API_URL, true));
    // A guest is outside the company. They see the threads they started and the answers to them, never what the team or another guest wrote.
    const all = await db.select({ c: t.comments, author: t.users.name }).from(t.comments).leftJoin(t.users, eq(t.users.id, t.comments.authorId)).where(eq(t.comments.emailId, email.id)).orderBy(asc(t.comments.createdAt)), me = guestId(link);
    const threads = new Set(all.filter(({ c }) => c.authorId === me && !c.parentId).map(({ c }) => c.id)), rawComments = all.filter(({ c }) => threads.has(c.parentId ?? c.id));
    const rv = await currentReview(db, email.id), standing = await s.reviews.guestStanding(db, link, email, rv);
    const sets = setsIn(email.doc), whoGets = new Map(enumerateVariants(email.doc).map((v) => [v.key, sets.map((set) => set.segments.find((x) => x.id === v.selection[set.id])?.condition ?? null)]));
    return {
      data: {
        email: {
          name: email.name,
          channel: email.channel,
          lang: email.lang,
          status: email.status,
          save_version: email.saveVersion,
          content_hash: email.contentHash,
          subject: email.doc.settings.subject,
          preheader: email.doc.settings.preheader,
          ...unseen(email.doc, ctx),
        },
        from: { name: standing.host?.name ?? null, company: company?.name ?? null },
        sections: email.doc.modules.map((m) => ({ id: m.id, name: m.name, parts: elementsOf(m).map((e) => ({ id: e.id, name: e.name ?? e.type })) })),
        variants: variants.map((v) => ({ key: v.key, label: v.label, rules: v.rules, who: whoGets.get(v.key) ?? [], html: v.html })),
        comments: rawComments.map(({ c, author }) => ({
          id: c.id,
          parent_id: c.parentId,
          module_id: c.moduleId,
          element_id: c.elementId,
          variant: c.variant,
          body: c.body,
          author: c.authorId === me ? `${link.reviewerName} (External)` : author ?? 'Reviewer',
          mine: c.authorId === me,
          resolved_at: c.resolvedAt,
          created_at: c.createdAt,
        })),
        review: rv
          ? {
              status: rv.status,
              save_version: rv.saveVersion,
              content_hash: rv.contentHash,
              stages: rv.stages.map((st) => ({
                key: st.key,
                name: st.name,
                decision: st.decision,
                // What an approver wrote is for the team. A guest gets back only what they wrote themselves.
                note: st.decidedBy === me ? st.note : null,
                mine: st.decidedBy === me,
                decided_by: st.decidedByName,
                decided_at: st.decidedAt,
                due_at: st.dueAt,
                overdue: st.overdue,
              })),
            }
          : null,
        reviewer: {
          name: link.reviewerName,
          stage_key: link.stageKey,
          can_comment: link.canComment,
          can_approve: standing.state === 'ready',
          standing: standing.state,
          signs_for: standing.state === 'comment_only' ? null : standing.host?.name ?? null,
          decided_at: link.decidedAt,
          expires_at: link.expiresAt,
        },
      },
    };
  });

  app.post('/v1/ext-review/:token/comments', { config: guestRateLimit, schema: { tags: rvTags, summary: 'Post a comment as an external guest reviewer', params: TokenParam, body: z.object({ body: z.string().trim().min(1).max(4000), module_id: z.number().int().optional(), element_id: z.number().int().optional(), variant: z.string().max(200).optional(), parent_id: z.string().optional() }).strict() } }, async (req, reply) => {
    const { link, email } = await resolveGuest(req.params.token);
    if (!link.canComment) throw new GalleyError('PERMISSION_DENIED', 'This review link does not allow commenting.');
    const b = req.body;
    const comment = await db.transaction(async (tx) => {
      if (b.module_id !== undefined && !email.doc.modules.some((m) => m.id === b.module_id)) throw new GalleyError('NOT_FOUND', 'That module is no longer in this email.');
      if (b.parent_id && !(await tx.select({ id: t.comments.id }).from(t.comments).where(and(eq(t.comments.id, b.parent_id), eq(t.comments.emailId, email.id), eq(t.comments.authorId, guestId(link)), isNull(t.comments.parentId)))).length) throw new GalleyError('NOT_FOUND', 'That thread no longer exists.');
      const [c] = await tx.insert(t.comments).values({
        tenantId: link.tenantId,
        emailId: email.id,
        parentId: b.parent_id ?? null,
        moduleId: b.module_id ?? null,
        elementId: b.element_id ?? null,
        variant: b.variant ?? null,
        body: b.body,
        authorId: guestId(link),
        saveVersion: email.saveVersion,
      }).returning();
      await audit(tx, { tenantId: link.tenantId, userId: `ext:${link.id}`, name: link.reviewerName, via: 'service', clientName: 'external-review' }, 'comment.added', { type: 'email', id: email.id }, {
        commentId: c!.id,
        moduleId: b.module_id ?? null,
        elementId: b.element_id ?? null,
        externalReviewer: true,
        linkId: link.id,
      });
      return c!;
    });
    return reply.code(201).send({
      data: {
        id: comment.id,
        parent_id: comment.parentId,
        module_id: comment.moduleId,
        element_id: comment.elementId,
        variant: comment.variant,
        body: comment.body,
        author: `${link.reviewerName} (External)`,
        created_at: comment.createdAt,
      },
    });
  });

  app.post('/v1/ext-review/:token/approve', { config: guestRateLimit, schema: { tags: rvTags, summary: 'Record an attested approval or change request from an external reviewer', params: TokenParam, body: z.object({ decision: z.enum(['approved', 'changes_requested']), content_hash: z.string().min(1).max(128), note: z.string().max(4000).optional() }).strict() } }, async (req) => {
    const { link } = await resolveGuest(req.params.token), b = req.body;
    const out = await s.reviews.decideAsGuest(link, { decision: b.decision, contentHash: b.content_hash, ...(b.note !== undefined ? { note: b.note } : {}) });
    return { data: { decision: b.decision, stage: out.stage.name, review_status: out.review.status, email_status: out.status, decided_at: out.review.stages.find((x) => x.id === out.stage.id)!.decidedAt } };
  });

  // ---------- Slack & Teams Notification Channels ----------
  const notifTags = ['Settings'];
  const channelView = (ch: typeof t.notificationChannels.$inferSelect, conn: { name: string; provider: string }) => ({
    id: ch.id,
    connection_id: ch.connectionId,
    connection_name: conn.name,
    provider: conn.provider,
    events: ch.events,
    enabled: ch.enabled,
    last_sent_at: ch.lastSentAt,
    last_error: ch.lastError,
    created_at: ch.createdAt,
  });

  app.get('/v1/notifications/channels', { schema: { tags: notifTags, summary: 'List Slack and Teams notification channels' } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'settings.manage');
    const rows = await db.select({ ch: t.notificationChannels, conn: { name: t.connections.name, provider: t.connections.provider } }).from(t.notificationChannels).innerJoin(t.connections, eq(t.connections.id, t.notificationChannels.connectionId)).where(and(eq(t.notificationChannels.tenantId, a.tenantId), isNull(t.connections.disconnectedAt))).orderBy(asc(t.notificationChannels.createdAt));
    return { data: rows.map(({ ch, conn }) => channelView(ch, conn)) };
  });

  app.post('/v1/notifications/channels', { schema: { tags: notifTags, summary: 'Subscribe a Slack or Teams connection to Galley events', body: z.object({ connection_id: z.string(), events: z.array(NotificationEventEnum).min(1).default(['review_requested', 'review_approved', 'changes_requested', 'signature_drift']), enabled: z.boolean().default(true) }).strict() } }, async (req, reply) => {
    const a = await s.actor(req); authorize(a, 'settings.manage');
    const conn = await loadConnection(db, a.tenantId, req.body.connection_id);
    if (conn.provider !== 'slack' && conn.provider !== 'teams') throw new GalleyError('VALIDATION', `${conn.name} is not a Slack or Microsoft Teams connection.`);
    const events = [...new Set(req.body.events)];
    const ch = await db.transaction(async (tx) => {
      const [created] = await tx.insert(t.notificationChannels).values({ tenantId: a.tenantId, connectionId: conn.id, events, enabled: req.body.enabled }).returning();
      await audit(tx, a, 'notification_channel.created', { type: 'notification_channel', id: created!.id }, { connectionId: conn.id, provider: conn.provider, events });
      return created!;
    });
    return reply.code(201).send({ data: channelView(ch, { name: conn.name, provider: conn.provider }) });
  });

  app.delete('/v1/notifications/channels/:id', { schema: { tags: notifTags, summary: 'Remove a notification channel', params: Id } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'settings.manage');
    await db.transaction(async (tx) => {
      const [deleted] = await tx.delete(t.notificationChannels).where(and(eq(t.notificationChannels.id, req.params.id), eq(t.notificationChannels.tenantId, a.tenantId))).returning();
      if (!deleted) throw new GalleyError('NOT_FOUND', 'Notification channel not found.');
      await audit(tx, a, 'notification_channel.deleted', { type: 'notification_channel', id: deleted.id }, { connectionId: deleted.connectionId });
    });
    return { ok: true };
  });

  app.post('/v1/notifications/test', { config: { rateLimit: { max: 15, timeWindow: '1 minute' } }, schema: { tags: notifTags, summary: 'Send a test notification to a channel, connection, or all enabled channels', body: z.object({ channel_id: z.string().optional(), connection_id: z.string().optional(), kind: NotificationEventEnum.default('review_requested') }).optional() } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'settings.manage');
    const kind: ChatNotificationKind = req.body?.kind ?? 'review_requested';
    const payload = {
      kind,
      title: 'Galley test notification',
      summary: `Test notification triggered by ${a.name}.`,
      url: `${env.WEB_URL}/admin/settings`,
      fields: [{ label: 'Triggered by', value: a.name }, { label: 'Event', value: kind }],
    };

    if (req.body?.channel_id) {
      const [found] = await db.select({ ch: t.notificationChannels, conn: t.connections }).from(t.notificationChannels).innerJoin(t.connections, eq(t.connections.id, t.notificationChannels.connectionId)).where(and(eq(t.notificationChannels.id, req.body.channel_id), eq(t.notificationChannels.tenantId, a.tenantId), isNull(t.connections.disconnectedAt)));
      if (!found) throw new GalleyError('NOT_FOUND', 'Notification channel not found.');
      try { await notifyChannel(d, found.ch, found.conn, payload); return { data: { sent: 1, failed: 0 } }; } catch (e) { throw upstream(e); }
    }

    if (req.body?.connection_id) {
      const conn = await loadConnection(db, a.tenantId, req.body.connection_id);
      if (conn.provider !== 'slack' && conn.provider !== 'teams') throw new GalleyError('VALIDATION', `${conn.name} is not a Slack or Microsoft Teams connection.`);
      try {
        const res = await chatConnector(toConfig(conn, env.SECRET_KEY)).notify(payload);
        return { data: { sent: res.ok ? 1 : 0, failed: res.ok ? 0 : 1 } };
      } catch (e) { throw upstream(e); }
    }

    return { data: await dispatchNotification(d, a.tenantId, payload) };
  });
}
