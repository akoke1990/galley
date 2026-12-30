import { z } from 'zod';
import { Hex, PERSON_FIELDS, type PersonField } from '@galley/ast';
import { renderQrSvg, renderVcard } from '@galley/compiler';
import { PROVIDERS, SANDBOX_ENTRA, mailboxConnector } from '@galley/connectors';
import { GalleyError, authorize, can, type Actor } from '@galley/governance';
import { t } from '../db/index.js';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { MAX_IMAGE } from '../services/assets.js';
import { audit } from '../services/audit.js';
import { currentReview } from '../services/reviews.js';
import { loadConnection, toConfig, upstream } from '../services/release.js';
import { SELF_FIELDS, loadPeople, settingsOf } from '../services/employees.js';
import { CSV_COLUMNS } from '../services/people-plan.js';
import type { BannerInput } from '../services/banners.js';
import { SIGNATURE_VERSIONS, TRANSPARENT_PNG, asSigner, qrPayloadFor, today, type Placed } from '../services/signatures.js';
import type { MailRule, RuleMatch } from '../db/signatures.js';
import { isSandboxOutlook } from '../services/rollouts.js';
import type { App, Services } from '../server.js';

const Id = z.object({ id: z.string() }), Field = z.enum(Object.keys(PERSON_FIELDS) as [PersonField, ...PersonField[]]), Edits = z.partialRecord(Field, z.string().max(1000).nullable());
const names = z.array(z.string().trim().min(1).max(160)).max(200), Match = z.object({ departments: names, offices: names, countries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(200), groups: names }).partial().strict();
const Rules = z.object({ rules: z.array(z.object({ signature_id: z.string(), match: Match.default({}) }).strict()).max(200) }).strict();
const System = z.enum(['google', 'microsoft']), MailRules = z.array(z.object({ system: System, match: z.object({ departments: names, offices: names, countries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(200), groups: names, domains: z.array(z.string().trim().toLowerCase().regex(/^(?:[a-z0-9-]+\.)+[a-z0-9-]{2,}$/)).max(200) }).partial().strict().default({}) }).strict()).max(100);
const FILTERS = ['active', 'unassigned', 'incomplete', 'no_mail', 'pilot', 'missing', 'left'] as const;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export function signatureRoutes(app: App, s: Services) {
  const { db, env } = s.d, { employees, signatures, rollouts } = s;
  const one = (x: Placed) => ({ id: x.row.id, email: x.row.email, facts: x.person.facts, country: x.person.country, groups: x.person.groups, from: x.person.from, sources: Object.keys(x.row.sources), left: x.person.left, missing_from_source: x.person.missing, mail: x.person.mail, pilot: x.row.pilot, event_badge: x.row.eventBadge ?? null, link_expires_at: x.row.linkHash && x.row.linkExpiresAt && x.row.linkExpiresAt > new Date() ? x.row.linkExpiresAt : null, signature: x.email ? { id: x.email.id, name: x.email.name } : null, missing: x.missing });
  const is: Record<(typeof FILTERS)[number], (x: Placed) => boolean> = { active: (x) => !x.person.left, unassigned: (x) => !x.person.left && !x.email, incomplete: (x) => !x.person.left && x.missing.length > 0, no_mail: (x) => !x.person.left && !x.person.mail.system, pilot: (x) => !x.person.left && x.row.pilot, missing: (x) => x.person.missing, left: (x) => x.person.left };
  const counts = (all: Placed[]) => Object.fromEntries(FILTERS.map((f) => [f, all.filter(is[f]).length])) as Record<(typeof FILTERS)[number], number>;
  const picture = async (req: { file(o: object): Promise<{ toBuffer(): Promise<Buffer>; fields: Record<string, unknown> } | undefined> }) => { const f = await req.file({ limits: { fileSize: MAX_IMAGE, files: 1 } }); if (!f) throw new GalleyError('VALIDATION', 'Choose a picture.'); return { body: await f.toBuffer(), fields: f.fields }; };
  const importView = (r: { id: string; changes: unknown[]; used: string[]; ignored: string[] }) => ({ data: r });

  // ---------- People ----------
  const people = ['Signatures: people'];
  app.get('/v1/people', { schema: { tags: people, summary: 'List people who can get a signature', querystring: z.object({ q: z.string().max(200).optional(), show: z.enum(FILTERS).default('active'), page: z.coerce.number().int().min(1).default(1), page_size: z.coerce.number().int().min(1).max(200).default(50) }) } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'signature.people');
    const all = await signatures.place(db, a.tenantId), term = req.query.q?.trim().toLowerCase(), rows = all.filter(is[req.query.show]).filter((x) => !term || [x.person.email, x.person.facts.name, x.person.facts.title, x.person.facts.department, x.person.facts.office].some((v) => v?.toLowerCase().includes(term))), at = (req.query.page - 1) * req.query.page_size;
    return { data: rows.slice(at, at + req.query.page_size).map(one), meta: { total: rows.length, counts: counts(all), page: req.query.page, page_size: req.query.page_size } };
  });
  app.post('/v1/people', { schema: { tags: people, summary: 'Add someone by hand', body: z.object({ email: z.string().max(254), name: z.string().trim().min(1).max(160) }).strict() } }, async (req, reply) => reply.code(201).send({ data: { id: await employees.add(await s.actor(req), req.body) } }));
  app.get('/v1/people/:id', { schema: { tags: people, summary: 'Read one person', params: Id } }, async (req) => { const a = await s.actor(req); authorize(a, 'signature.people'); const [x] = await signatures.place(db, a.tenantId, [req.params.id]); if (!x) throw new GalleyError('NOT_FOUND', 'Person not found.'); return { data: one(x) }; });
  app.patch('/v1/people/:id', { schema: { tags: people, summary: 'Correct details, choose the mail system, change the pilot group, or mark as left', description: 'A corrected value wins over HR and the directory until it is set to null. An empty value hides the detail.', params: Id, body: z.object({ edits: Edits, pilot: z.boolean(), left: z.boolean(), mail: System.nullable() }).partial().strict() } }, async (req) => { const a = await s.actor(req); await employees.update(a, req.params.id, req.body as Parameters<typeof employees.update>[2]); return { data: one((await signatures.place(db, a.tenantId, [req.params.id]))[0]!) }; });
  app.post('/v1/people/mail', { schema: { tags: people, summary: 'Choose the mail system for several people', description: 'null goes back to the rules and the sources.', body: z.object({ ids: z.array(z.string()).min(1).max(20_000), mail: System.nullable() }).strict() } }, async (req) => ({ data: { changed: await employees.setMail(await s.actor(req), req.body.ids, req.body.mail) } }));
  app.delete('/v1/people/:id', { schema: { tags: people, summary: 'Erase a person', description: 'Removes their details, photo and the saved copy of their earlier signature. Their mailbox is not touched.', params: Id } }, async (req) => { await employees.erase(await s.actor(req), req.params.id); return { ok: true }; });
  app.post('/v1/people/:id/photo', { schema: { tags: people, summary: 'Add or replace a photo', params: Id, consumes: ['multipart/form-data'] } }, async (req) => { const a = await s.actor(req); authorize(a, 'signature.people'); await employees.photo(a, req.params.id, (await picture(req as never)).body); return { ok: true }; });
  app.delete('/v1/people/:id/photo', { schema: { tags: people, summary: 'Remove a photo', params: Id } }, async (req) => { await employees.photo(await s.actor(req), req.params.id, null); return { ok: true }; });
  app.post('/v1/people/:id/signature', { schema: { tags: people, summary: 'Get one person’s finished signature to copy', description: 'Only an approved design is given out.', params: Id } }, async (req) => ({ data: await signatures.copyFor(await s.actor(req), req.params.id) }));
  app.get('/v1/people/:id/aliases', { schema: { tags: people, summary: 'List Gmail send-as aliases for one person', params: Id, querystring: z.object({ connection_id: z.string().optional() }) } }, async (req) => {
    const a = await s.actor(req);
    authorize(a, can(a.role, 'signature.rollout') ? 'signature.rollout' : 'signature.people');
    const { row } = await employees.one(db, a.tenantId, req.params.id);
    let conn;
    if (req.query.connection_id) {
      conn = await loadConnection(db, a.tenantId, req.query.connection_id);
      if (conn.provider !== 'gmail') throw new GalleyError('VALIDATION', `${conn.name} is not a Gmail mailbox connection.`);
    } else {
      const conns = await db.select().from(t.connections).where(and(eq(t.connections.tenantId, a.tenantId), eq(t.connections.provider, 'gmail'), isNull(t.connections.disconnectedAt)));
      if (!conns.length) throw new GalleyError('INVALID_STATE', 'Gmail is not connected yet.');
      if (conns.length > 1) throw new GalleyError('VALIDATION', 'Choose which Gmail connection to use.');
      conn = conns[0]!;
    }
    const box = mailboxConnector(toConfig(conn, env.SECRET_KEY));
    if (!box.listAliases) throw new GalleyError('VALIDATION', `${conn.name} does not support send-as aliases.`);
    try {
      return { data: { email: row.email, aliases: (await box.listAliases(row.email)).map(({ address, isPrimary, verified }) => ({ address, isPrimary, verified })) } };
    } catch (e) {
      throw upstream(e);
    }
  });
  app.get('/v1/people/:id/vcard', { schema: { tags: people, summary: 'Download a person’s vCard (.vcf)', params: Id } }, async (req, reply) => {
    const a = await s.actor(req); authorize(a, 'signature.people');
    const [{ person }, [tenant]] = await Promise.all([employees.one(db, a.tenantId, req.params.id), db.select({ name: t.tenants.name }).from(t.tenants).where(eq(t.tenants.id, a.tenantId))]);
    const vcf = renderVcard({ ...asSigner(person), ...(tenant?.name ? { company: tenant.name } : {}) });
    const file = (person.facts.name || person.email).replace(/[^\w.-]+/g, '-').slice(0, 80) || 'contact';
    return reply.header('content-disposition', `attachment; filename="${file}.vcf"`).header('x-content-type-options', 'nosniff').type('text/vcard; charset=utf-8').send(vcf);
  });
  app.get('/v1/people/:id/qr', { schema: { tags: people, summary: 'Render a scannable contact QR code (SVG)', params: Id, querystring: z.object({ size: z.coerce.number().int().min(32).max(512).default(160), fg: Hex.optional(), bg: Hex.optional() }) } }, async (req, reply) => {
    const a = await s.actor(req); authorize(a, 'signature.people');
    const [{ person }, [tenant]] = await Promise.all([employees.one(db, a.tenantId, req.params.id), db.select({ name: t.tenants.name }).from(t.tenants).where(eq(t.tenants.id, a.tenantId))]);
    const svg = renderQrSvg(qrPayloadFor(asSigner(person), tenant?.name), { size: req.query.size, ...(req.query.fg ? { fg: req.query.fg } : {}), ...(req.query.bg ? { bg: req.query.bg } : {}) });
    return reply.header('cache-control', 'private, max-age=300').header('x-content-type-options', 'nosniff').type('image/svg+xml; charset=utf-8').send(svg);
  });
  app.post('/v1/people/links', { schema: { tags: people, summary: 'Make personal links', description: 'Each address is shown once. A new link ends the earlier one.', body: z.object({ ids: z.array(z.string()).min(1).max(5000) }).strict() } }, async (req) => ({ data: await employees.links(await s.actor(req), req.body.ids) }));
  app.delete('/v1/people/:id/link', { schema: { tags: people, summary: 'End a personal link', params: Id } }, async (req) => { await employees.endLink(await s.actor(req), req.params.id); return { ok: true }; });

  app.post('/v1/people/imports/csv', { bodyLimit: 8 * 1024 * 1024, schema: { tags: people, summary: 'Preview a file', body: z.object({ csv: z.string().min(1).max(8_000_000), missing_left: z.boolean().default(false) }).strict() } }, async (req) => importView(await employees.previewCsv(await s.actor(req), req.body.csv, req.body.missing_left)));
  app.post('/v1/people/imports/connection', { schema: { tags: people, summary: 'Preview a read from HR, Google Workspace or Microsoft Entra ID', body: z.object({ connection_id: z.string() }).strict() } }, async (req) => importView(await employees.previewSystem(await s.actor(req), req.body.connection_id)));
  app.post('/v1/people/imports/directory', { schema: { tags: people, summary: 'Preview people from the company directory' } }, async (req) => importView(await employees.previewDirectory(await s.actor(req))));
  app.post('/v1/people/imports/:id/apply', { schema: { tags: people, summary: 'Apply exactly what was previewed', params: Id } }, async (req) => ({ data: await employees.applyImport(await s.actor(req), req.params.id) }));

  const settings = async (a: Actor) => {
    const [x, all, scim] = await Promise.all([settingsOf(db, a.tenantId), loadPeople(db, a.tenantId), db.select({ n: sql<number>`count(*)::int` }).from(t.scimUsers).where(and(eq(t.scimUsers.tenantId, a.tenantId), isNull(t.scimUsers.deletedAt)))]), list = (f: (p: (typeof all)[number]['person']) => (string | undefined)[]) => [...new Set(all.filter((p) => !p.person.left).flatMap((p) => f(p.person)).filter((v): v is string => !!v))].sort((p, q) => p.localeCompare(q));
    return { offices: x.offices, self_fields: x.selfFields, self_field_options: SELF_FIELDS, synced_at: x.syncedAt, mail_rules: x.mailRules, directory_people: scim[0]!.n, csv_columns: CSV_COLUMNS, outlook: can(a.role, 'settings.manage') ? x.outlook : null, outlook_ready: !!x.outlook, outlook_sandbox: !!x.outlook && isSandboxOutlook(env, x.outlook), sandbox_outlook: x.outlook && isSandboxOutlook(env, x.outlook) ? `${new URL(env.SANDBOX_URL).origin}${SANDBOX_ENTRA.path}/outlook` : null, outlook_script: x.outlook ? `${s.outlook.address(s.outlook.keyOf(a.tenantId))}/run.js` : null, choices: { domains: [...new Set(all.filter((p) => !p.person.left).map((p) => p.row.email.split('@')[1]!))].sort(), departments: list((p) => [p.facts.department]), offices: [...new Set([...x.offices.map((o) => o.name), ...list((p) => [p.facts.office])])].sort((p, q) => p.localeCompare(q)), countries: [...new Set([...x.offices.map((o) => o.country).filter(Boolean), ...list((p) => [p.country])])].sort(), groups: list((p) => p.groups) } };
  };
  app.get('/v1/people/settings', { schema: { tags: people, summary: 'Offices, self-service, mail systems and choices for rules' } }, async (req) => { const a = await s.actor(req); authorize(a, 'signature.people'); return { data: await settings(a) }; });
  app.patch('/v1/people/settings', { schema: { tags: people, summary: 'Change offices, self-service or the Outlook add-in', body: z.object({ offices: z.array(z.object({ name: z.string().max(160), address: z.string().max(240), country: z.string().max(60) }).strict()).max(500), self_fields: z.array(Field).max(20), mail_rules: MailRules, outlook: z.object({ directory_id: z.guid(), client_id: z.guid() }).strict().nullable() }).partial().strict() } }, async (req) => {
    const a = await s.actor(req), b = req.body;
    await employees.saveSettings(a, { ...(b.offices ? { offices: b.offices } : {}), ...(b.self_fields ? { selfFields: b.self_fields } : {}), ...(b.mail_rules ? { mailRules: b.mail_rules as MailRule[] } : {}), ...(b.outlook !== undefined ? { outlook: b.outlook && { directoryId: b.outlook.directory_id.toLowerCase(), clientId: b.outlook.client_id.toLowerCase() } } : {}) });
    return { data: await settings(a) };
  });

  // ---------- Designs and who gets them ----------
  const sig = ['Signatures'];
  app.get('/v1/signatures', { schema: { tags: sig, summary: 'List signatures and how many people each one reaches' } }, async (req) => {
    const a = await s.actor(req), { rows } = await s.docs.list(a, { channel: 'signature', page: 1, pageSize: 100 }), placed = await signatures.place(db, a.tenantId), sees = can(a.role, 'signature.people');
    const data = []; for (const r of rows) { const release = await signatures.latest(db, r.id), review = await currentReview(db, r.id), stage = review?.status === 'open' ? review.stages.find((x) => !x.decision)?.name ?? null : null; data.push({ id: r.id, name: r.name, status: r.status, library_id: r.libraryId, library: r.libraryName, updated_at: r.updatedAt, save_version: r.saveVersion, content_hash: r.contentHash, people: placed.filter((x) => !x.person.left && x.email?.id === r.id).length, blocked: r.status === 'approved' ? await signatures.blocked(a, r.id) : null, waiting_on: stage, released: release ? { at: release.createdAt, current: release.contentHash === r.contentHash } : null }); }
    return { data, meta: { counts: sees ? counts(placed) : null } };
  });
  app.get('/v1/signatures/:id/people', { schema: { tags: sig, summary: 'See the design with real people’s details', params: Id, querystring: z.object({ q: z.string().max(200).optional(), person: z.string().optional(), day: day.optional(), version: z.enum(SIGNATURE_VERSIONS).default('full'), limit: z.coerce.number().int().min(1).max(60).default(30), offset: z.coerce.number().int().min(0).default(0) }) } }, async (req) => ({ data: await signatures.preview(await s.actor(req), req.params.id, { ...(req.query.q ? { q: req.query.q } : {}), ...(req.query.person ? { ids: [req.query.person] } : {}), limit: req.query.limit, offset: req.query.offset, version: req.query.version, day: req.query.day ?? today() }) }));
  const asRules = (r: z.output<typeof Rules>['rules']) => r.map((x) => ({ emailId: x.signature_id, match: x.match as Record<string, string[]> }));
  app.get('/v1/signatures/rules', { schema: { tags: sig, summary: 'Who gets which signature' } }, async (req) => { const a = await s.actor(req); authorize(a, 'signature.people'); return { data: (await signatures.rules(db, a.tenantId)).map((r) => ({ signature_id: r.emailId, match: r.match })) }; });
  app.put('/v1/signatures/rules', { schema: { tags: sig, summary: 'Replace the rules', description: 'Read from the top. The first rule that matches decides. A rule with nothing filled in matches everyone.', body: Rules } }, async (req) => { await signatures.saveRules(await s.actor(req), asRules(req.body.rules)); return { ok: true }; });
  app.post('/v1/signatures/rules/try', { schema: { tags: sig, summary: 'See what rules would do without saving them', body: Rules } }, async (req) => {
    const all = (await signatures.tryRules(await s.actor(req), asRules(req.body.rules))).filter((x) => !x.person.left);
    return { data: { total: all.length, per_rule: req.body.rules.map((_, i) => all.filter((x) => x.rule?.position === i).length), people: all.map((x) => ({ id: x.row.id, name: x.person.facts.name || x.row.email, email: x.row.email, title: x.person.facts.title ?? '', department: x.person.facts.department ?? '', office: x.person.facts.office ?? '', country: x.person.country, rule: x.rule ? x.rule.position : null, signature: x.email ? { id: x.email.id, name: x.email.name } : null, missing: x.missing })) } };
  });

  // ---------- Rollout ----------
  const roll = ['Signatures: rollout'], Conn = z.object({ connection_id: z.string().optional() }), Start = Conn.extend({ audience: z.enum(['pilot', 'everyone']), signature_ids: z.array(z.string()).max(200).optional(), include_aliases: z.boolean().default(false) }).strict(), how = (b: z.output<typeof Start>) => ({ connectionId: b.connection_id, only: b.signature_ids, includeAliases: b.include_aliases });
  app.get('/v1/signatures/status', { schema: { tags: roll, summary: 'How things stand for each person, in Gmail and in Outlook', description: 'Gmail says what was written to the mailbox. Outlook says when its add-in last fetched the signature, which is not the same thing.', querystring: Conn } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'signature.rollout'); const st = await rollouts.states(a, await signatures.place(db, a.tenantId), req.query.connection_id);
    return { data: st.people.filter(({ x, gmail, outlook }) => !x.person.left || gmail?.restorable || outlook?.offered).map(({ x, gmail, outlook }) => ({ id: x.row.id, name: x.person.facts.name || x.row.email, email: x.row.email, pilot: x.row.pilot, left: x.person.left, mail: x.person.mail, signature: x.email ? { id: x.email.id, name: x.email.name } : null, missing: x.missing, gmail, outlook })), meta: { google: st.google, google_problem: st.google_problem, microsoft: st.microsoft, sandbox: st.sandbox } };
  });
  app.get('/v1/signatures/rollouts', { schema: { tags: roll, summary: 'Recent rollouts' } }, async (req) => ({ data: await rollouts.list(await s.actor(req)) }));
  app.get('/v1/signatures/rollouts/:id', { schema: { tags: roll, summary: 'Result for each person', params: Id } }, async (req) => ({ data: await rollouts.results(await s.actor(req), req.params.id) }));
  app.post('/v1/signatures/rollouts/plan', { schema: { tags: roll, summary: 'See who a rollout would reach, and who has to wait and why', body: Start } }, async (req) => ({ data: await rollouts.plan(await s.actor(req), req.body.audience, how(req.body)) }));
  app.post('/v1/signatures/rollouts', { schema: { tags: roll, summary: 'Send approved signatures to Gmail and Outlook', description: 'Needs a signed-in person. Writes to Gmail mailboxes and offers the signature to the Outlook add-in, each for the people who use it. In each system, the pilot group must have received this exact version before everyone can.', body: Start } }, async (req, reply) => reply.code(202).send({ data: await rollouts.start(await s.actor(req), req.body.audience, how(req.body)) }));
  app.post('/v1/signatures/rollouts/:id/retry', { schema: { tags: roll, summary: 'Try again where it failed', params: Id } }, async (req) => { await rollouts.retry(await s.actor(req), req.params.id); return { ok: true }; });
  app.post('/v1/signatures/restore', { schema: { tags: roll, summary: 'Undo a rollout', description: 'For Google, puts back the signature that was in the mailbox before. For Microsoft, stops offering a signature to the add-in.', body: Conn.extend({ system: System, people: z.union([z.literal('everyone'), z.array(z.string()).min(1).max(20_000)]) }).strict() } }, async (req, reply) => reply.code(202).send({ data: await rollouts.restore(await s.actor(req), req.body.system, req.body.people, req.body.connection_id) }));
  app.post('/v1/signatures/check', { schema: { tags: roll, summary: 'Look for signatures changed in Gmail', body: Conn.strict() } }, async (req, reply) => reply.code(202).send({ data: await rollouts.lookForChanges(await s.actor(req), req.body.connection_id) }));

  // ---------- A person's own page ----------
  // The token is the only proof of who is asking, so guesses are limited hard and it never appears in an address.
  const own = ['Signatures: personal page'], config = { rateLimit: { max: 30, timeWindow: '1 minute' } }, Token = z.object({ token: z.string().min(20).max(200) });
  const page = async (token: string) => {
    const row = await employees.byLink(db, token), { person } = await employees.one(db, row.tenantId, row.id), { selfFields } = await settingsOf(db, row.tenantId), [company] = await db.select({ name: t.tenants.name }).from(t.tenants).where(eq(t.tenants.id, row.tenantId));
    const [signature, availableBadges] = await Promise.all([signatures.ownFor(row.tenantId, row.id), signatures.availableBadgesFor(row.tenantId, row.id)]);
    return { company: company!.name, name: person.facts.name ?? '', email: person.email, facts: person.facts, may_edit: selfFields, corrected: Object.keys(row.edits), photo_url: person.facts.photo ? `${env.API_URL}/a/${row.photoId}` : null, expires_at: row.linkExpiresAt, event_badge: row.eventBadge ?? null, available_badges: availableBadges, signature };
  };
  app.post('/v1/my-signature', { config, schema: { tags: own, summary: 'Open a personal page', body: Token.strict() } }, async (req) => ({ data: await page(req.body.token) }));
  app.patch('/v1/my-signature', { config, schema: { tags: own, summary: 'Correct your own details or choose an approved event badge', body: Token.extend({ edits: Edits.optional(), event_badge: z.string().max(80).nullable().optional() }).strict() } }, async (req) => {
    if (req.body.event_badge !== undefined) {
      const row = await employees.byLink(db, req.body.token);
      const available = await signatures.availableBadgesFor(row.tenantId, row.id);
      await employees.setOwnBadge(req.body.token, req.body.event_badge, available.map((b) => b.key));
    }
    if (req.body.edits && Object.keys(req.body.edits).length) {
      await employees.editOwn(req.body.token, req.body.edits as Partial<Record<PersonField, string | null>>);
    }
    return { data: await page(req.body.token) };
  });
  app.post('/v1/my-signature/photo', { config, schema: { tags: own, summary: 'Add your photo', consumes: ['multipart/form-data'] } }, async (req) => {
    const f = await picture(req as never), token = (f.fields.token as { value?: unknown } | undefined)?.value; if (typeof token !== 'string') throw new GalleyError('NOT_FOUND', 'This link has expired or was replaced. Ask for a new one.');
    await employees.editOwn(token, {}, f.body); return { data: await page(token) };
  });
  app.delete('/v1/my-signature/photo', { config, schema: { tags: own, summary: 'Remove your photo', body: Token.strict() } }, async (req) => { await employees.editOwn(req.body.token, {}, null); return { data: await page(req.body.token) }; });
  app.post('/v1/my-signature/vcard', { config, schema: { tags: own, summary: 'Download your own vCard (.vcf)', body: Token.strict() } }, async (req, reply) => {
    const row = await employees.byLink(db, req.body.token);
    const [{ person }, [tenant]] = await Promise.all([employees.one(db, row.tenantId, row.id), db.select({ name: t.tenants.name }).from(t.tenants).where(eq(t.tenants.id, row.tenantId))]);
    const vcf = renderVcard({ ...asSigner(person), ...(tenant?.name ? { company: tenant.name } : {}) });
    const file = (person.facts.name || person.email).replace(/[^\w.-]+/g, '-').slice(0, 80) || 'contact';
    return reply.header('content-disposition', `attachment; filename="${file}.vcf"`).header('x-content-type-options', 'nosniff').type('text/vcard; charset=utf-8').send(vcf);
  });
  app.post('/v1/my-signature/qr', { config, schema: { tags: own, summary: 'Generate your own scannable contact QR code (SVG)', body: Token.extend({ size: z.number().int().min(32).max(512).default(160), fg: Hex.optional(), bg: Hex.optional() }).strict() } }, async (req, reply) => {
    const row = await employees.byLink(db, req.body.token);
    const [{ person }, [tenant]] = await Promise.all([employees.one(db, row.tenantId, row.id), db.select({ name: t.tenants.name }).from(t.tenants).where(eq(t.tenants.id, row.tenantId))]);
    const svg = renderQrSvg(qrPayloadFor(asSigner(person), tenant?.name), { size: req.body.size, ...(req.body.fg ? { fg: req.body.fg } : {}), ...(req.body.bg ? { bg: req.body.bg } : {}) });
    return reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff').type('image/svg+xml; charset=utf-8').send(svg);
  });

  // ---------- Banners ----------
  const ban = ['Signatures: banners'], { banners } = s, picked = z.string().max(100), link = z.string().trim().max(500), words = z.string().trim().max(200);
  const BannerEdit = z.object({
    name: z.string().trim().min(1).max(160), library_id: z.string(), image_asset_id: picked.nullable(), alt_text: words, target_url: link,
    variant_b_asset_id: picked.nullable(), variant_b_alt_text: words.nullable(), variant_b_target_url: link.nullable(),
    from_date: day.nullable(), to_date: day.nullable(), targeting: Match, utm_campaign: z.string().trim().max(120).nullable(),
  }).partial().strict();
  const bannerInput = (b: z.infer<typeof BannerEdit>) => ({ name: b.name, libraryId: b.library_id, assetId: b.image_asset_id, alt: b.alt_text, url: b.target_url, bAssetId: b.variant_b_asset_id, bAlt: b.variant_b_alt_text, bUrl: b.variant_b_target_url, from: b.from_date, to: b.to_date, targeting: b.targeting as RuleMatch | undefined, utm: b.utm_campaign }) as BannerInput;
  app.get('/v1/signatures/banners', { schema: { tags: ban, summary: 'List signature banners, with what is live and who has to sign next', querystring: z.object({ waiting: z.enum(['0', '1']).optional() }) } }, async (req) => ({ data: await banners.list(await s.actor(req), req.query.waiting === '1') }));
  app.post('/v1/signatures/banners', { schema: { tags: ban, summary: 'Start a banner. Nothing shows until it is approved', body: BannerEdit.required({ name: true, library_id: true }) } }, async (req, reply) => reply.code(201).send({ data: await banners.create(await s.actor(req), { ...bannerInput(req.body), name: req.body.name, libraryId: req.body.library_id }) }));
  app.patch('/v1/signatures/banners/:id', { schema: { tags: ban, summary: 'Change the working copy. The approved version keeps running', params: Id, body: BannerEdit } }, async (req) => ({ data: await banners.update(await s.actor(req), req.params.id, bannerInput(req.body)) }));
  app.post('/v1/signatures/banners/:id/review', { schema: { tags: ban, summary: 'Ask for approval', params: Id } }, async (req) => ({ data: await banners.ask(await s.actor(req), req.params.id) }));
  app.post('/v1/signatures/banners/:id/review/decision', { schema: { tags: ban, summary: 'Approve a banner or send it back', params: Id, body: z.object({ decision: z.enum(['approved', 'changes_requested']), hash: z.string().max(100), note: z.string().max(2000).optional() }).strict() } }, async (req) => ({ data: await banners.decide(await s.actor(req), req.params.id, req.body) }));
  app.post('/v1/signatures/banners/:id/status', { schema: { tags: ban, summary: 'Pause, resume or archive a banner', params: Id, body: z.object({ status: z.enum(['active', 'paused', 'archived']) }).strict() } }, async (req) => ({ data: await banners.set(await s.actor(req), req.params.id, req.body.status) }));
  app.delete('/v1/signatures/banners/:id', { schema: { tags: ban, summary: 'Delete a banner', params: Id } }, async (req) => { await banners.remove(await s.actor(req), req.params.id); return { ok: true }; });
  app.get('/v1/signatures/banners/:id/analytics', { schema: { tags: ban, summary: 'How often a banner’s picture was loaded and its link opened', description: 'Loads are not people. Some mail apps load pictures ahead of time and others keep a copy, so use these to compare, not to count readers.', params: Id } }, async (req) => ({ data: await banners.analytics(await s.actor(req), req.params.id) }));

  // Opened by mail readers, without signing in. They only ever answer with what was approved.
  const outside = { config: { rateLimit: { max: 600, timeWindow: '1 minute' } }, schema: { hide: true, params: Id, querystring: z.object({ v: z.enum(['a', 'b']).optional(), d: z.string().max(200).optional(), c: z.string().max(10).optional(), s: z.string().max(40).optional() }) } } as const;
  app.get('/b/:id/image', outside, async (req, reply) => {
    const x = await banners.picture(req.params.id, req.query);
    return reply.header('cache-control', 'public, max-age=300').header('x-content-type-options', 'nosniff').header('access-control-allow-origin', '*').header('cross-origin-resource-policy', 'cross-origin').type(x?.mime ?? 'image/png').send(x?.body ?? TRANSPARENT_PNG);
  });
  app.get('/b/:id/click', outside, async (req, reply) => {
    const to = await banners.destination(req.params.id, req.query); reply.header('cache-control', 'no-store');
    return to ? reply.code(302).redirect(to) : reply.code(404).type('text/html; charset=utf-8').send('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link not available</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem"><h1 style="font-size:1.5rem">This link is no longer available</h1><p>The company that sent it has switched it off.</p></body></html>');
  });

  // ---------- Scheduled directory sync ----------
  const syncView = (row?: typeof t.signatureSyncSchedules.$inferSelect) => ({
    enabled: row?.enabled ?? false,
    interval_minutes: row?.intervalMinutes ?? 360,
    auto_rollout: row?.autoRollout ?? false,
    connection_ids: row?.connectionIds ?? [],
    last_run_at: row?.lastRunAt ?? null,
    last_summary: row?.lastSummary ?? null,
    updated_at: row?.updatedAt ?? null,
  });
  app.get('/v1/signatures/sync-schedule', { schema: { tags: people, summary: 'Read scheduled directory sync settings' } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'signature.people');
    const [row] = await db.select().from(t.signatureSyncSchedules).where(eq(t.signatureSyncSchedules.tenantId, a.tenantId));
    return { data: syncView(row) };
  });
  app.put('/v1/signatures/sync-schedule', { schema: { tags: people, summary: 'Update scheduled directory sync settings', body: z.object({ enabled: z.boolean(), interval_minutes: z.number().int().min(15).max(10080).default(360), auto_rollout: z.boolean().default(false), connection_ids: z.array(z.string()).max(20).default([]) }).strict() } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'signature.people'); const b = req.body; if (b.auto_rollout) authorize(a, 'signature.rollout');
    if (b.connection_ids.length) {
      const found = await db.select().from(t.connections).where(and(eq(t.connections.tenantId, a.tenantId), inArray(t.connections.id, b.connection_ids), isNull(t.connections.disconnectedAt)));
      if (found.length !== new Set(b.connection_ids).size) throw new GalleyError('NOT_FOUND', 'One or more connections were not found.');
      const bad = found.find((c) => PROVIDERS[c.provider as keyof typeof PROVIDERS]?.kind !== 'people');
      if (bad) throw new GalleyError('VALIDATION', `${bad.name} is not a people directory connection.`);
    }
    const row = await db.transaction(async (tx) => {
      const set = { enabled: b.enabled, intervalMinutes: b.interval_minutes, autoRollout: b.auto_rollout, connectionIds: b.connection_ids, updatedBy: a.userId, updatedAt: new Date() };
      const [saved] = await tx.insert(t.signatureSyncSchedules).values({ tenantId: a.tenantId, ...set }).onConflictDoUpdate({ target: t.signatureSyncSchedules.tenantId, set }).returning();
      await audit(tx, a, 'signature_sync_schedule.updated', { type: 'signature_sync_schedule', id: a.tenantId }, { enabled: b.enabled, intervalMinutes: b.interval_minutes, autoRollout: b.auto_rollout, connections: b.connection_ids.length });
      return saved!;
    });
    return { data: syncView(row) };
  });
  app.post('/v1/signatures/sync-schedule/run', { schema: { tags: people, summary: 'Compare the people systems with Galley now', description: 'Changes no one and sends nothing. Apply an import to bring changes in.' } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'signature.people'); const row = async () => (await db.select().from(t.signatureSyncSchedules).where(eq(t.signatureSyncSchedules.tenantId, a.tenantId)))[0];
    await s.scheduler.syncOnce(a, await row(), false); return { data: syncView(await row()) };
  });
}
