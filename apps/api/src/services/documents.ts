import { and, desc, eq, getTableColumns, ilike, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { canonicalJson, contentHash, elementsOf, findModule, instantiate, type Doc, type ElementPatch, type ModuleDef } from '@galley/ast';
import { GalleyError, Op, applyOps, assertLibrary, authorize, locked, migrateModuleInstance, runQa, type Actor, type Declined, type QaReport } from '@galley/governance';
import { compileVariants, type RenderOptions } from '@galley/compiler';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import { audit } from './audit.js';
import { chosenOps, matchProposals, openProposal, type AiLabel } from './proposals.js';
import { loadLibrary, visibleSegmentSets, type LibraryContext } from './library.js';
import { matchOriginal, outdated, untranslated, versionsToMeet, type Lift } from './translation.js';

/** What the audit log keeps of a refusal. */
const logged = (all: Declined[]) => all.map(({ code, rule, path, message, attempted }) => ({ code, rule, path, message, attempted: attempted ?? null }));
/** What clients may send. Segment Sets are named by id so a caller can never supply its own audience rules. */
const applySet = Op.options.find((o) => o.shape.op.value === 'apply_segment_set');
export const ClientOp = z.discriminatedUnion('op', [...Op.options.filter((o) => o !== applySet), (applySet as z.ZodObject).omit({ set: true }).extend({ segmentSetId: z.string() })] as never) as unknown as z.ZodType<ClientOp>;
export type ClientOp = Exclude<Op, { op: 'apply_segment_set' }> | (Omit<Extract<Op, { op: 'apply_segment_set' }>, 'set'> & { segmentSetId: string });
export type EmailRow = typeof t.emails.$inferSelect;
export interface WriteResult { email: EmailRow; applied: string[]; declined: Declined[] }

const DYNAMIC = new Set(['apply_segment_set', 'update_segment', 'remove_segment_set']);
const STRUCTURAL = new Set(['add_module', 'delete_module', 'duplicate_module', 'reorder', 'move_module', 'apply_segment_set', 'remove_segment_set']);

export const renderOptions = (ctx: LibraryContext, apiUrl: string, annotate = false): Omit<RenderOptions, 'dialect'> => ({ brand: ctx.brand, library: ctx.library, annotate, resolveAsset: (s) => (s.startsWith('asset:') ? `${apiUrl}/a/${s.slice(6)}` : s) });

export async function loadEmail(db: Db | Tx, actor: Actor, id: string, lock = false): Promise<EmailRow> {
  const q = db.select().from(t.emails).where(and(eq(t.emails.id, id), eq(t.emails.tenantId, actor.tenantId)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new GalleyError('NOT_FOUND', 'Email not found.');
  try { assertLibrary(actor, row.libraryId); } catch { throw new GalleyError('NOT_FOUND', 'Email not found.'); }
  if (row.channel === 'signature') peopleOnly(actor);
  return row;
}
/** Signatures reach people's mailboxes with their details in them, so assistants and API tokens can neither read nor change them. */
const peopleOnly = (actor: Actor) => { if (actor.via === 'agent') throw new GalleyError('PERMISSION_DENIED', 'That is an employee signature. Signatures are read and edited in Galley, not through an assistant.'); };

/** Fills image facts from the asset record, so size and weight can't be misreported by a client. */
async function resolveImages(tx: Db | Tx, actor: Actor, ops: Op[]): Promise<Op[]> {
  const patches: ElementPatch[] = ops.flatMap((o) => (o.op === 'update_element' ? [o.patch] : o.op === 'update_segment' ? o.segment.elements.map((e) => e.patch) : o.op === 'apply_segment_set' ? o.segments.flatMap((s) => s.elements.map((e) => e.patch)) : []));
  const others = ops.flatMap((o) => (o.op === 'update_module_style' ? [o.backgroundImage] : o.op === 'update_settings' || o.op === 'set_settings' ? [o.gmailAnnotation?.logoUrl] : []));
  const srcs = [...new Set([...patches.flatMap((p) => [p.src, ...(p.slides?.map((s) => s.src) ?? [])]), ...others].filter((s): s is string => !!s?.startsWith('asset:')))].map((s) => s.slice(6));
  if (!srcs.length) return ops;
  const found = new Map((await tx.select().from(t.assets).where(and(eq(t.assets.tenantId, actor.tenantId), inArray(t.assets.id, srcs)))).map((a) => [a.id, a]));
  for (const s of srcs) if (!found.has(s)) throw new GalleyError('NOT_FOUND', `Image ${s} is not in your asset library.`);
  for (const p of patches) if (p.src?.startsWith('asset:')) { const a = found.get(p.src.slice(6))!; Object.assign(p, { width: a.width, height: a.height, bytes: a.bytes }); if (p.alt === undefined && a.alt) p.alt = a.alt; }
  return ops;
}

export class DocumentService {
  constructor(private d: Deps) {}

  /** The only path that changes a document. Web, REST, MCP, AI, Figma and localization all end here. */
  async write(actor: Actor, id: string, input: { ops: ClientOp[]; saveVersion?: number; reason?: string; /** Signed by the server when AI suggested these changes. */ proposal?: string; /** Set by server code only, never from a request. */ ai?: AiLabel }): Promise<WriteResult> {
    for (const s of new Set(input.ops.map((o) => (DYNAMIC.has(o.op) ? 'dynamic-content:write' as const : 'emails:write' as const)))) authorize(actor, 'email.edit', s);
    if (!input.ops.length) throw new GalleyError('VALIDATION', 'Send at least one change.');
    const p = input.proposal ? openProposal(this.d.env.SECRET_KEY, actor, id, input.proposal) : null, sent = p ? chosenOps(p, input.ops) : input.ops;
    const out = await this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, id, true);
      if (row.status === 'deployed') throw new GalleyError('INVALID_STATE', 'Deployed emails cannot be edited. Copy it and edit the copy.');
      if (input.saveVersion !== undefined && input.saveVersion !== row.saveVersion) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Read it again and reapply your change.', { yours: input.saveVersion, current: row.saveVersion });
      if (p && p.saveVersion !== row.saveVersion) throw new GalleyError('VERSION_CONFLICT', 'The email changed after AI suggested this. Ask for new suggestions.', { yours: p.saveVersion, current: row.saveVersion });
      const ctx = await loadLibrary(tx, actor, row.libraryId);
      // The label comes from the signature or from the server's own record, so a client can't invent it, and leaving it out changes nothing.
      const label = p ? { how: 'accepted' as const, proposal: p.id, kind: p.kind, provider: p.provider, model: p.model, accepted: sent.length, offered: p.ops.length } : input.ai ?? await matchProposals(tx, actor.tenantId, id, sent, row.doc), ai = label ? { ai: label } : {};
      const { ops, declined } = await this.prepare(tx, actor, row, ctx, sent);
      const r = applyOps(row.doc, ops, ctx);
      const all = [...declined, ...r.declined];
      const email = r.applied.length ? await this.save(tx, actor, row, r.doc, `${p ? 'AI suggestion: ' : ''}${r.applied.join('; ')}`.slice(0, 300)) : row;
      if (r.applied.length) await audit(tx, actor, 'email.edited', { type: 'email', id }, { saveVersion: email.saveVersion, applied: r.applied, contentHash: email.contentHash, ...(input.reason ? { reason: input.reason } : {}), ...ai });
      if (all.length) await audit(tx, actor, 'guardrail.declined', { type: 'email', id }, { declined: logged(all), ...ai });
      return { email, applied: r.applied, declined: all };
    });
    if (!out.applied.length && out.declined.length) {
      const only = out.declined.every((x) => x.code === 'LOCKED_CONTENT');
      throw new GalleyError(only ? 'LOCKED_CONTENT' : 'GUARDRAIL_VIOLATION', out.declined[0]!.message, { declined: out.declined, save_version: out.email.saveVersion });
    }
    return out;
  }

  /** Tries one operation on a working copy with everything a save checks, including translation locks. Stores nothing. */
  trial(actor: Actor, row: EmailRow, ctx: LibraryContext) {
    return async (doc: Doc, op: ClientOp): Promise<{ doc: Doc; declined: Declined[] }> => { const { ops, declined } = await this.prepare(this.d.db, actor, row, ctx, [op]), r = applyOps(doc, ops, ctx); return { doc: r.doc, declined: [...declined, ...r.declined] }; };
  }

  private async prepare(tx: Db | Tx, actor: Actor, row: EmailRow, ctx: LibraryContext, input: ClientOp[]): Promise<{ ops: Op[]; declined: Declined[] }> {
    const declined: Declined[] = [], ops: Op[] = [];
    const sets = input.some((o) => o.op === 'apply_segment_set') ? await visibleSegmentSets(tx, actor.tenantId, ctx.row.id) : [];
    for (const o of structuredClone(input)) {
      if (row.sourceId && STRUCTURAL.has(o.op)) { declined.push(locked('modules', 'This is a linked translation. Its structure follows the source email.')); continue; }
      if (o.op === 'apply_segment_set') {
        const { segmentSetId, ...rest } = o, set = sets.find((s) => s.id === segmentSetId || s.name === segmentSetId);
        if (!set) throw new GalleyError('NOT_FOUND', 'That Segment Set is not available in this library.');
        ops.push({ ...rest, set: { ...set.data, id: set.id } });
      } else ops.push(o);
    }
    return { ops: await resolveImages(tx, actor, ops), declined };
  }

  /** Persists a new document state. Any earlier review stops counting, because it approved different content. */
  async save(tx: Tx, actor: Actor, row: EmailRow, doc: Doc, label: string): Promise<EmailRow> {
    const hash = contentHash(doc), saveVersion = row.saveVersion + 1;
    const [email] = await tx.update(t.emails).set({ doc, contentHash: hash, saveVersion, status: 'draft', updatedAt: new Date() }).where(eq(t.emails.id, row.id)).returning();
    await tx.insert(t.emailVersions).values({ emailId: row.id, saveVersion, label, doc, contentHash: hash, createdBy: actor.userId });
    const voided = await tx.update(t.reviews).set({ status: 'superseded' }).where(and(eq(t.reviews.emailId, row.id), inArray(t.reviews.status, ['open', 'approved']), sql`${t.reviews.contentHash} <> ${hash}`)).returning({ id: t.reviews.id });
    if (voided.length) await audit(tx, actor, 'review.superseded', { type: 'email', id: row.id }, { reviews: voided.map((v) => v.id), reason: 'Content changed after review was requested.' });
    return email!;
  }

  async create(actor: Actor, input: { name: string; libraryId?: string; templateId?: string; copyOf?: string; moduleKeys?: string[]; channel?: Doc['channel']; lang?: string; tags?: string[]; project?: string; brief?: string }): Promise<EmailRow> {
    authorize(actor, 'email.edit', 'emails:write');
    return this.d.db.transaction((tx) => this.createIn(tx, actor, input));
  }
  async createIn(tx: Tx, actor: Actor, input: Parameters<DocumentService['create']>[1]): Promise<EmailRow> {
    if ([input.templateId, input.copyOf, input.moduleKeys].filter(Boolean).length !== 1) throw new GalleyError('VALIDATION', 'Start from exactly one of a template, an existing email or a list of modules.');
    let doc: Doc, libraryId = input.libraryId;
    if (input.templateId) {
      const [tpl] = await tx.select().from(t.templates).where(and(eq(t.templates.id, input.templateId), eq(t.templates.tenantId, actor.tenantId)));
      if (!tpl) throw new GalleyError('NOT_FOUND', 'Template not found.');
      const lib = await loadLibrary(tx, actor, libraryId ?? tpl.libraryId);
      if (lib.row.id !== tpl.libraryId) throw new GalleyError('VALIDATION', 'That template belongs to a different library.');
      doc = tpl.doc; libraryId = tpl.libraryId;
    } else if (input.copyOf) {
      const src = await loadEmail(tx, actor, input.copyOf);
      const target = libraryId ? (await loadLibrary(tx, actor, libraryId)).row.id : src.libraryId;
      if (target !== src.libraryId) authorize({ ...actor, via: 'session' }, 'email.copy_across');
      doc = src.doc; libraryId = target;
    } else {
      if (!libraryId) throw new GalleyError('VALIDATION', 'Choose a library.');
      const c = await loadLibrary(tx, actor, libraryId), channel = input.channel ?? 'email';
      const pick = (k: string) => { const m = c.modules.find((x) => x.key === k); if (!m || !m.channels.includes(channel)) throw new GalleyError('VALIDATION', `Module "${k}" is not available in this library.`); return m; };
      const fixed = (k?: string) => { const m = c.modules.find((x) => x.key === k); return m?.channels.includes(channel) ? [m] : []; };
      const body = input.moduleKeys!.filter((k) => k !== c.library.fixedHeader && k !== c.library.fixedFooter).map(pick);
      doc = { channel, lang: c.library.languages[0]!, settings: { title: '', subject: '', preheader: '' }, tracking: {}, modules: [...fixed(c.library.fixedHeader), ...body, ...fixed(c.library.fixedFooter)].map((m, i) => instantiate(m, i + 1)) };
      libraryId = c.row.id;
    }
    if (doc.channel === 'signature') peopleOnly(actor);
    const ctx = await loadLibrary(tx, actor, libraryId!), lang = input.lang ?? doc.lang;
    if (!ctx.library.languages.includes(lang)) throw new GalleyError('VALIDATION', `${lang} is not a language this library supports.`, { languages: ctx.library.languages });
    const badTag = input.tags?.find((x) => !ctx.library.tags.includes(x));
    if (badTag) throw new GalleyError('VALIDATION', `Tag "${badTag}" is not set up in this library.`, { tags: ctx.library.tags });
    // A hand-written text version is in one language. In another, Galley writes it from the translated copy.
    const { plainTextOverride: _text, ...settings } = doc.settings;
    doc = structuredClone({ ...doc, lang, ...(lang === doc.lang ? {} : { settings }) });
    if (input.templateId || input.moduleKeys) doc.settings.title = input.name.slice(0, ctx.library.settings.title.maxChars);
    // Tracking follows the target library. Modules it does not carry are flagged by QA as removed and block release.
    doc.tracking = { ...Object.fromEntries(ctx.library.tracking.params.filter((p) => p.level === 'campaign' && p.default).map((p) => [p.key, p.default!])), ...Object.fromEntries(Object.entries(doc.tracking).filter(([k]) => ctx.library.tracking.params.some((p) => p.key === k))) };
    // A new draft starts on current module versions, so rules published after the template was made apply to it. Copies keep optional updates as a choice.
    const old = doc.modules.filter((m) => { const def = ctx.modules.find((x) => x.key === m.key); return def && def.version > m.version && (input.templateId || def.updatePolicy === 'mandatory'); });
    if (old.length) doc = applyOps(doc, old.map((m) => ({ op: 'update_module_version' as const, moduleId: m.id })), ctx).doc;
    const hash = contentHash(doc);
    const [row] = await tx.insert(t.emails).values({ tenantId: actor.tenantId, libraryId: ctx.row.id, name: input.name, channel: doc.channel, lang, tags: input.tags ?? [], project: input.project ?? null, doc, contentHash: hash, brief: input.brief ?? null, createdBy: actor.userId, createdVia: actor.via === 'session' ? 'web' : actor.clientName ?? actor.via }).returning();
    await tx.insert(t.emailVersions).values({ emailId: row!.id, saveVersion: 1, label: 'Created', doc, contentHash: hash, createdBy: actor.userId });
    await audit(tx, actor, 'email.created', { type: 'email', id: row!.id }, { name: input.name, from: input.templateId ? `template ${input.templateId}` : input.copyOf ? `email ${input.copyOf}` : 'modules', contentHash: hash });
    return row!;
  }

  /** Creates and fills a draft in one call. Content is addressed by position against the source. */
  async build(actor: Actor, input: Parameters<DocumentService['create']>[1] & { settings?: { title?: string; subject?: string; preheader?: string }; tracking?: Record<string, string>; variation?: string; content?: { position: number; elements: { position: number; patch: ElementPatch }[] }[] }): Promise<WriteResult> {
    // Refuse disabled settings before creating anything, so a refused call leaves no stray draft.
    if (input.settings) {
      const [tpl] = input.templateId ? await this.d.db.select({ l: t.templates.libraryId }).from(t.templates).where(and(eq(t.templates.id, input.templateId), eq(t.templates.tenantId, actor.tenantId))) : [];
      const lib = await loadLibrary(this.d.db, actor, input.libraryId ?? tpl?.l ?? (input.copyOf ? (await loadEmail(this.d.db, actor, input.copyOf)).libraryId : ''));
      const off = (Object.keys(input.settings) as ('title' | 'subject' | 'preheader')[]).filter((k) => input.settings![k] !== undefined && !lib.library.settings[k].enabled);
      if (off.length) throw new GalleyError('FIELD_NOT_ENABLED', `${off.join(', ')} not enabled for this library.`, { fields: off });
    }
    const row = await this.create(actor, input), ops: ClientOp[] = [];
    if (input.settings && Object.keys(input.settings).length) ops.push({ op: 'update_settings', ...input.settings });
    if (input.tracking && Object.keys(input.tracking).length) ops.push({ op: 'set_tracking', values: input.tracking });
    if (input.variation) ops.push({ op: 'apply_variation', variation: input.variation });
    const misses: Declined[] = [];
    for (const c of input.content ?? []) {
      const m = row.doc.modules[c.position - 1];
      for (const e of c.elements) {
        const el = m && elementsOf(m)[e.position - 1];
        if (el) ops.push({ op: 'update_element', moduleId: m.id, elementId: el.id, patch: e.patch });
        else misses.push({ code: 'GUARDRAIL_VIOLATION', rule: 'position-unknown', path: `content.${c.position}.${e.position}`, message: `There is no element ${e.position} in module ${c.position} of the source.` });
      }
    }
    if (!ops.length) return { email: row, applied: ['created'], declined: misses };
    try { const r = await this.write(actor, row.id, { ops, saveVersion: row.saveVersion }); return { ...r, declined: [...misses, ...r.declined] }; }
    catch (e) { // The draft exists even when every edit was declined. Report both facts.
      if (e instanceof GalleyError && (e.code === 'GUARDRAIL_VIOLATION' || e.code === 'LOCKED_CONTENT')) return { email: row, applied: ['created'], declined: [...misses, ...(e.details as { declined: Declined[] }).declined] };
      throw e;
    }
  }

  async restore(actor: Actor, id: string, version: number, saveVersion: number): Promise<EmailRow> {
    authorize(actor, 'email.edit', 'emails:write');
    return this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, id, true);
      if (row.status === 'deployed') throw new GalleyError('INVALID_STATE', 'Deployed emails cannot be edited. Copy it and edit the copy.');
      if (saveVersion !== row.saveVersion) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Read it again first.', { current: row.saveVersion });
      const [v] = await tx.select().from(t.emailVersions).where(and(eq(t.emailVersions.emailId, id), eq(t.emailVersions.saveVersion, version))).limit(1);
      if (!v) throw new GalleyError('NOT_FOUND', 'Version not found.');
      const email = await this.save(tx, actor, row, v.doc, `Restored version ${version}`);
      await audit(tx, actor, 'email.restored', { type: 'email', id }, { from: version, saveVersion: email.saveVersion, contentHash: email.contentHash });
      return email;
    });
  }

  async list(actor: Actor, q: { q?: string; status?: string; libraryId?: string; channel?: string; lang?: string; tag?: string; sourceId?: string; archived?: boolean; page: number; pageSize: number }) {
    authorize(actor, 'email.read', 'emails:read');
    const w: SQL[] = [eq(t.emails.tenantId, actor.tenantId), eq(t.emails.archived, q.archived ?? false)];
    if (actor.libraryIds.length) w.push(inArray(t.emails.libraryId, actor.libraryIds));
    if (q.q) w.push(ilike(t.emails.name, `%${q.q.replace(/[\\%_]/g, '\\$&')}%`));
    if (q.status) w.push(eq(t.emails.status, q.status as EmailRow['status']));
    if (q.libraryId) w.push(eq(t.emails.libraryId, q.libraryId));
    // Signatures have their own place, so a plain list of campaigns leaves them out.
    w.push(q.channel ? eq(t.emails.channel, q.channel as Doc['channel']) : ne(t.emails.channel, 'signature'));
    if (q.lang) w.push(eq(t.emails.lang, q.lang));
    if (q.sourceId) w.push(eq(t.emails.sourceId, q.sourceId));
    if (q.tag) w.push(sql`${t.emails.tags} ? ${q.tag}`);
    const where = and(...w), { doc: _d, sourceDoc: _s, brief: _b, ...cols } = getTableColumns(t.emails);
    const [rows, [n]] = await Promise.all([
      this.d.db.select({ ...cols, libraryName: t.libraries.name, author: t.users.name }).from(t.emails).innerJoin(t.libraries, eq(t.libraries.id, t.emails.libraryId)).leftJoin(t.users, eq(t.users.id, t.emails.createdBy)).where(where).orderBy(desc(t.emails.updatedAt)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
      this.d.db.select({ n: sql<number>`count(*)::int` }).from(t.emails).where(where),
    ]);
    return { rows, total: n!.n };
  }

  async read(actor: Actor, id: string) { authorize(actor, 'email.read', 'emails:read'); const row = await loadEmail(this.d.db, actor, id); return { row, ctx: await loadLibrary(this.d.db, actor, row.libraryId) }; }
  async compile(actor: Actor, id: string, annotate: boolean) { const { row, ctx } = await this.read(actor, id); return { row, ctx, variants: compileVariants(row.doc, renderOptions(ctx, this.d.env.API_URL, annotate)) }; }

  async qa(actor: Actor, id: string, record = true): Promise<{ row: EmailRow; report: QaReport }> {
    const { row, ctx, variants } = await this.compile(actor, id, true), report = runQa(variants, ctx);
    if (record) await this.d.db.transaction(async (tx) => {
      await tx.insert(t.qaReports).values({ emailId: id, contentHash: row.contentHash, saveVersion: row.saveVersion, report });
      await audit(tx, actor, 'qa.checked', { type: 'email', id }, { passed: report.passed, blocking: report.issues.filter((i) => i.severity === 'block').length, warnings: report.issues.filter((i) => i.severity === 'warn').length, versions: report.variantsChecked.length, contentHash: row.contentHash });
    });
    return { row, report };
  }

  // ---------- Linked localization ----------
  async localize(actor: Actor, id: string, langs: string[]): Promise<EmailRow[]> {
    authorize(actor, 'email.edit', 'emails:write');
    return this.d.db.transaction(async (tx) => {
      const src = await loadEmail(tx, actor, id), out: EmailRow[] = [];
      if (src.sourceId) throw new GalleyError('VALIDATION', 'Translate from the source email, not from another translation.');
      for (const lang of new Set(langs)) {
        if (lang === src.lang) throw new GalleyError('VALIDATION', `The source is already in ${lang}.`);
        const [dupe] = await tx.select({ id: t.emails.id }).from(t.emails).where(and(eq(t.emails.sourceId, id), eq(t.emails.lang, lang), eq(t.emails.archived, false)));
        if (dupe) throw new GalleyError('VALIDATION', `There is already a linked ${lang} version.`, { emailId: dupe.id });
        const row = await this.createIn(tx, actor, { name: `${src.name} (${lang})`, copyOf: id, lang, tags: src.tags });
        const [linked] = await tx.update(t.emails).set({ sourceId: id, sourceDoc: src.doc }).where(eq(t.emails.id, row.id)).returning();
        await audit(tx, actor, 'email.localized', { type: 'email', id: row.id }, { sourceId: id, lang, sourceStatus: src.status });
        out.push(linked!);
      }
      return out;
    });
  }
  /** What changed in the source since this translation last matched it, the copy that is still untranslated, and translated copy whose source now says something else. */
  async drift(actor: Actor, id: string) {
    const { row } = await this.read(actor, id);
    if (!row.sourceId || !row.sourceDoc) return null;
    const src = await loadEmail(this.d.db, actor, row.sourceId), base = row.sourceDoc, changes: { moduleId: number; elementId?: number; name: string; kind: 'added' | 'removed' | 'changed' }[] = [];
    const strip = (e: object) => { const { guardrails: _g, ...x } = e as { guardrails?: unknown }; return canonicalJson(x); };
    for (const m of src.doc.modules) {
      const b = findModule(base, m.id);
      if (!b) { changes.push({ moduleId: m.id, name: m.name, kind: 'added' }); continue; }
      const old = new Map(elementsOf(b).map((e) => [e.id, e]));
      for (const e of elementsOf(m)) if (!old.has(e.id) || strip(old.get(e.id)!) !== strip(e)) changes.push({ moduleId: m.id, elementId: e.id, name: `${m.name} / ${e.name ?? e.type}`, kind: 'changed' });
      if (canonicalJson(b.dynamic ?? null) !== canonicalJson(m.dynamic ?? null)) changes.push({ moduleId: m.id, name: `${m.name} / audience versions`, kind: 'changed' });
    }
    for (const b of base.modules) if (!findModule(src.doc, b.id)) changes.push({ moduleId: b.id, name: b.name, kind: 'removed' });
    if (canonicalJson(base.settings) !== canonicalJson(src.doc.settings)) changes.push({ moduleId: 0, name: 'Subject and settings', kind: 'changed' });
    return { sourceId: src.id, sourceName: src.name, sourceLang: src.lang, sourceVersion: src.saveVersion, inSync: changes.length === 0, changes, untranslated: untranslated(row.doc, base), outdated: outdated(row.doc, base, src.doc) };
  }
  /** Takes structure from the source and keeps finished translations. What nobody translated yet follows the source. */
  async syncSource(actor: Actor, id: string, saveVersion: number): Promise<{ email: EmailRow; declined: Declined[] }> {
    authorize(actor, 'email.edit', 'emails:write');
    return this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, id, true);
      if (!row.sourceId) throw new GalleyError('VALIDATION', 'This email is not a linked translation.');
      if (row.status === 'deployed') throw new GalleyError('INVALID_STATE', 'Deployed emails cannot be edited.');
      if (saveVersion !== row.saveVersion) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Read it again first.', { current: row.saveVersion });
      const src = await loadEmail(tx, actor, row.sourceId), was = row.sourceDoc ?? src.doc, ctx = { ...(await loadLibrary(tx, actor, row.libraryId)), channel: row.doc.channel }, defs = new Map<string, ModuleDef>();
      for (const { key, version } of versionsToMeet(row.doc, was, src.doc)) { const [hit] = await tx.select({ def: t.modules.def }).from(t.modules).where(and(eq(t.modules.tenantId, actor.tenantId), eq(t.modules.key, key), eq(t.modules.version, version), eq(t.modules.status, 'published'))); if (hit) defs.set(`${key}@${version}`, hit.def); }
      const lift: Lift = (m, version) => { const def = defs.get(`${m.key}@${version}`); if (!def) throw new GalleyError('NOT_FOUND', `Version ${version} of ${m.name} is missing, so this translation cannot be matched.`); return migrateModuleInstance(m, def, ctx); };
      const { doc, declined } = matchOriginal(row.doc, was, src.doc, lift);
      const email = await this.save(tx, actor, row, doc, 'Synced structure from source');
      await tx.update(t.emails).set({ sourceDoc: src.doc }).where(eq(t.emails.id, id));
      await audit(tx, actor, 'email.source_synced', { type: 'email', id }, { sourceId: src.id, sourceVersion: src.saveVersion });
      if (declined.length) await audit(tx, actor, 'guardrail.declined', { type: 'email', id }, { declined: logged(declined) });
      return { email, declined };
    });
  }
}
