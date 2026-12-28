import { z } from 'zod';
import { PERSON_FIELDS, type PersonField } from '@galley/ast';
import { SANDBOX_ENTRA } from '@galley/connectors';
import { GalleyError, authorize, can, type Actor } from '@galley/governance';
import { t } from '../db/index.js';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { MAX_IMAGE } from '../services/assets.js';
import { currentReview } from '../services/reviews.js';
import { SELF_FIELDS, loadPeople, settingsOf } from '../services/employees.js';
import { CSV_COLUMNS } from '../services/people-plan.js';
import { today, type Placed } from '../services/signatures.js';
import type { MailRule } from '../db/signatures.js';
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
  const one = (x: Placed) => ({ id: x.row.id, email: x.row.email, facts: x.person.facts, country: x.person.country, groups: x.person.groups, from: x.person.from, sources: Object.keys(x.row.sources), left: x.person.left, missing_from_source: x.person.missing, mail: x.person.mail, pilot: x.row.pilot, link_expires_at: x.row.linkHash && x.row.linkExpiresAt && x.row.linkExpiresAt > new Date() ? x.row.linkExpiresAt : null, signature: x.email ? { id: x.email.id, name: x.email.name } : null, missing: x.missing });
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
  app.get('/v1/signatures/:id/people', { schema: { tags: sig, summary: 'See the design with real people’s details', params: Id, querystring: z.object({ q: z.string().max(200).optional(), person: z.string().optional(), day: day.optional(), limit: z.coerce.number().int().min(1).max(60).default(30), offset: z.coerce.number().int().min(0).default(0) }) } }, async (req) => ({ data: await signatures.preview(await s.actor(req), req.params.id, { ...(req.query.q ? { q: req.query.q } : {}), ...(req.query.person ? { ids: [req.query.person] } : {}), limit: req.query.limit, offset: req.query.offset, day: req.query.day ?? today() }) }));
  const asRules = (r: z.output<typeof Rules>['rules']) => r.map((x) => ({ emailId: x.signature_id, match: x.match as Record<string, string[]> }));
  app.get('/v1/signatures/rules', { schema: { tags: sig, summary: 'Who gets which signature' } }, async (req) => { const a = await s.actor(req); authorize(a, 'signature.people'); return { data: (await signatures.rules(db, a.tenantId)).map((r) => ({ signature_id: r.emailId, match: r.match })) }; });
  app.put('/v1/signatures/rules', { schema: { tags: sig, summary: 'Replace the rules', description: 'Read from the top. The first rule that matches decides. A rule with nothing filled in matches everyone.', body: Rules } }, async (req) => { await signatures.saveRules(await s.actor(req), asRules(req.body.rules)); return { ok: true }; });
  app.post('/v1/signatures/rules/try', { schema: { tags: sig, summary: 'See what rules would do without saving them', body: Rules } }, async (req) => {
    const all = (await signatures.tryRules(await s.actor(req), asRules(req.body.rules))).filter((x) => !x.person.left);
    return { data: { total: all.length, per_rule: req.body.rules.map((_, i) => all.filter((x) => x.rule?.position === i).length), people: all.map((x) => ({ id: x.row.id, name: x.person.facts.name || x.row.email, email: x.row.email, title: x.person.facts.title ?? '', department: x.person.facts.department ?? '', office: x.person.facts.office ?? '', country: x.person.country, rule: x.rule ? x.rule.position : null, signature: x.email ? { id: x.email.id, name: x.email.name } : null, missing: x.missing })) } };
  });

  // ---------- Rollout ----------
  const roll = ['Signatures: rollout'], Conn = z.object({ connection_id: z.string().optional() }), Start = Conn.extend({ audience: z.enum(['pilot', 'everyone']), signature_ids: z.array(z.string()).max(200).optional() }).strict(), how = (b: z.output<typeof Start>) => ({ connectionId: b.connection_id, only: b.signature_ids });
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
    return { company: company!.name, name: person.facts.name ?? '', email: person.email, facts: person.facts, may_edit: selfFields, corrected: Object.keys(row.edits), photo_url: person.facts.photo ? `${env.API_URL}/a/${row.photoId}` : null, expires_at: row.linkExpiresAt, signature: await signatures.ownFor(row.tenantId, row.id) };
  };
  app.post('/v1/my-signature', { config, schema: { tags: own, summary: 'Open a personal page', body: Token.strict() } }, async (req) => ({ data: await page(req.body.token) }));
  app.patch('/v1/my-signature', { config, schema: { tags: own, summary: 'Correct your own details', body: Token.extend({ edits: Edits }).strict() } }, async (req) => { await employees.editOwn(req.body.token, req.body.edits as Partial<Record<PersonField, string | null>>); return { data: await page(req.body.token) }; });
  app.post('/v1/my-signature/photo', { config, schema: { tags: own, summary: 'Add your photo', consumes: ['multipart/form-data'] } }, async (req) => {
    const f = await picture(req as never), token = (f.fields.token as { value?: unknown } | undefined)?.value; if (typeof token !== 'string') throw new GalleyError('NOT_FOUND', 'This link has expired or was replaced. Ask for a new one.');
    await employees.editOwn(token, {}, f.body); return { data: await page(token) };
  });
  app.delete('/v1/my-signature/photo', { config, schema: { tags: own, summary: 'Remove your photo', body: Token.strict() } }, async (req) => { await employees.editOwn(req.body.token, {}, null); return { data: await page(req.body.token) }; });
}
