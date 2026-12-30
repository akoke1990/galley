import { and, desc, eq } from 'drizzle-orm';
import { PROVIDERS, emailConnector } from '@galley/connectors';
import { DEFAULT_PLAN, GalleyError, authorize, readExperiment, type Actor, type ExperimentPlan } from '@galley/governance';
import { contentHash, type Doc } from '@galley/ast';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import type { AbTestFocus, AbTestStatus, AbTestVariant } from '../db/v2.js';
import { audit } from './audit.js';
import { loadEmail, type ClientOp, type DocumentService, type EmailRow, type WriteResult } from './documents.js';
import { loadLibrary } from './library.js';
import { matchProposals } from './proposals.js';
import { loadConnection, toConfig, upstream } from './release.js';

type TestRow = typeof t.abTests.$inferSelect;
export interface VersionInput { key: string; label: string; hypothesis?: string; subject?: string; preheader?: string; ops?: ClientOp[] }
/** A version changes what an email says. Its sections and order stay as they are, so the test measures one thing. */
const COPY = new Set(['update_settings', 'update_element']);
const names = (l: { label: string }[]) => l.map((v) => v.label).join(' and ');

/**
 * Split tests. The brand rules apply to every version, the numbers come only from the platform that sent them,
 * and a person chooses which version wins. Galley never supplies a number of its own.
 */
export class ExperimentService {
  constructor(private d: Deps, private docs: DocumentService) {}

  view(r: TestRow) {
    const reading = readExperiment(r.variants.map((v) => ({ key: v.key, label: v.label, counts: v.metrics ? { sent: v.metrics.sent, clicks: v.metrics.clicks } : null })), r.plan);
    return { id: r.id, email_id: r.emailId, name: r.name, focus: r.focus, status: r.status, plan: r.plan, connection_id: r.connectionId, variants: r.variants, reading, winner_key: r.winnerKey, created_by: r.createdBy, created_at: r.createdAt, updated_at: r.updatedAt };
  }
  private async load(tx: Db | Tx, actor: Actor, emailId: string, testId: string, lock = false): Promise<TestRow> {
    const q = tx.select().from(t.abTests).where(and(eq(t.abTests.id, testId), eq(t.abTests.emailId, emailId), eq(t.abTests.tenantId, actor.tenantId))), [row] = await (lock ? q.for('update') : q);
    if (!row) throw new GalleyError('NOT_FOUND', 'A/B test not found.');
    return row;
  }
  async list(actor: Actor, emailId: string) {
    authorize(actor, 'email.read', 'emails:read');
    await loadEmail(this.d.db, actor, emailId);
    return (await this.d.db.select().from(t.abTests).where(and(eq(t.abTests.tenantId, actor.tenantId), eq(t.abTests.emailId, emailId))).orderBy(desc(t.abTests.createdAt))).map((r) => this.view(r));
  }

  /** What a version would save, leaving out anything the email already says. */
  private changes(doc: Doc, v: VersionInput | AbTestVariant): ClientOp[] {
    const own = (k: 'subject' | 'preheader') => (v[k] !== undefined && v[k] !== doc.settings[k] ? { [k]: v[k] } : {}), settings = { ...own('subject'), ...own('preheader') };
    return [...(Object.keys(settings).length ? [{ op: 'update_settings', ...settings } as ClientOp] : []), ...((v.ops ?? []) as ClientOp[])];
  }
  /** Tries every version against the same rules as a save. Returns them with a note of who wrote the words. */
  private async vet(actor: Actor, row: EmailRow, versions: VersionInput[]): Promise<AbTestVariant[]> {
    if (new Set(versions.map((v) => v.key)).size !== versions.length) throw new GalleyError('VALIDATION', 'Every version needs its own key.');
    const ctx = await loadLibrary(this.d.db, actor, row.libraryId), attempt = this.docs.trial(actor, row, ctx), said = new Map<string, string>(), out: AbTestVariant[] = [];
    for (const v of versions) {
      const ops = this.changes(row.doc, v);
      if (ops.some((o) => !COPY.has(o.op))) throw new GalleyError('VALIDATION', `${v.label}: a version can change wording, images and links, but not which sections there are.`);
      let doc = row.doc;
      for (const op of ops) {
        const r = await attempt(doc, op);
        if (r.declined.length) throw new GalleyError(r.declined.every((x) => x.code === 'LOCKED_CONTENT') ? 'LOCKED_CONTENT' : 'GUARDRAIL_VIOLATION', `${v.label}: ${r.declined[0]!.message}`, { version: v.key, declined: r.declined });
        doc = r.doc;
      }
      const hash = contentHash(doc), twin = said.get(hash);
      if (twin) throw new GalleyError('VALIDATION', `${twin} and ${v.label} say the same thing. Change one of them.`);
      said.set(hash, v.label);
      const ai = ops.length ? await this.d.db.transaction((tx) => matchProposals(tx, actor.tenantId, row.id, ops, row.doc)) : null;
      out.push({ key: v.key, label: v.label, ...(v.hypothesis ? { hypothesis: v.hypothesis } : {}), ...(v.subject !== undefined ? { subject: v.subject } : {}), ...(v.preheader !== undefined ? { preheader: v.preheader } : {}), ...(v.ops?.length ? { ops: v.ops } : {}), ...(ai ? { ai: { proposal: ai.how === 'generated' ? '' : ai.proposal, provider: ai.provider, model: ai.model } } : {}) });
    }
    return out;
  }

  async create(actor: Actor, emailId: string, input: { name: string; focus: AbTestFocus; variants: VersionInput[]; plan?: ExperimentPlan }) {
    authorize(actor, 'email.edit', 'emails:write');
    const row = await loadEmail(this.d.db, actor, emailId);
    if (row.channel !== 'email') throw new GalleyError('VALIDATION', 'Only emails can be split tested.');
    const variants = await this.vet(actor, row, input.variants), plan = input.plan ?? DEFAULT_PLAN;
    return this.d.db.transaction(async (tx) => {
      const [test] = await tx.insert(t.abTests).values({ tenantId: actor.tenantId, emailId, name: input.name, focus: input.focus, variants, plan, createdBy: actor.userId }).returning();
      await audit(tx, actor, 'ab_test.created', { type: 'email', id: emailId }, { testId: test!.id, name: test!.name, focus: test!.focus, plan, variants: variants.map((v) => ({ key: v.key, label: v.label, ...(v.ai ? { ai: v.ai } : {}) })) });
      return this.view(test!);
    });
  }

  async update(actor: Actor, emailId: string, testId: string, input: { name?: string; status?: AbTestStatus; variants?: VersionInput[]; plan?: ExperimentPlan; winnerKey?: string | null }) {
    authorize(actor, 'email.edit', 'emails:write');
    if (input.winnerKey !== undefined && actor.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'A person chooses the winning version, in Galley.');
    const row = await loadEmail(this.d.db, actor, emailId), variants = input.variants && await this.vet(actor, row, input.variants);
    return this.d.db.transaction(async (tx) => {
      const test = await this.load(tx, actor, emailId, testId, true), measured = test.variants.some((v) => v.metrics), versions = variants ?? test.variants;
      if (measured && (variants || input.plan)) throw new GalleyError('INVALID_STATE', 'This test has results, and they belong to the versions that were sent. Start a new test to change them.');
      const winnerKey = input.winnerKey === undefined ? test.winnerKey : input.winnerKey;
      if (winnerKey !== null && !versions.some((v) => v.key === winnerKey)) throw new GalleyError('VALIDATION', `This test has no version "${winnerKey}".`);
      const status = input.status ?? (input.winnerKey === undefined ? test.status : winnerKey ? 'completed' : measured ? 'running' : 'draft');
      const [saved] = await tx.update(t.abTests).set({ ...(input.name !== undefined ? { name: input.name } : {}), ...(input.plan ? { plan: input.plan } : {}), status, variants: versions, winnerKey, updatedAt: new Date() }).where(eq(t.abTests.id, test.id)).returning();
      const v = this.view(saved!), chosen = winnerKey !== null && winnerKey !== test.winnerKey;
      // The record says what the numbers showed when the choice was made, because a person may choose against them.
      await audit(tx, actor, chosen ? 'ab_test.winner_chosen' : 'ab_test.updated', { type: 'email', id: emailId }, { testId: test.id, status, winnerKey, ...(chosen ? { evidence: { verdict: v.reading.verdict, best: v.reading.best, needed: v.reading.needed, versions: v.reading.arms.map((x) => ({ key: x.key, sent: x.sent, clickRate: x.rate, p: x.p })) } } : {}) });
      return v;
    });
  }

  /** Asks the sending platform about every version at once. It is all of them or none, so versions are never compared across different days. */
  async pull(actor: Actor, emailId: string, testId: string, input: { connectionId?: string; externalIds?: Record<string, string> } = {}) {
    authorize(actor, 'email.edit', 'emails:write');
    const { db, env } = this.d, row = await loadEmail(db, actor, emailId), test = await this.load(db, actor, emailId, testId), connId = input.connectionId ?? test.connectionId;
    if (test.status === 'completed') throw new GalleyError('INVALID_STATE', 'This test is finished. Clear the chosen version to get new numbers.');
    if (!connId) throw new GalleyError('VALIDATION', 'Choose the platform that sent these versions.');
    const conn = await loadConnection(db, actor.tenantId, connId), stray = Object.keys(input.externalIds ?? {}).find((k) => !test.variants.some((v) => v.key === k));
    if (conn.libraryIds.length && !conn.libraryIds.includes(row.libraryId)) throw new GalleyError('VALIDATION', `${conn.name} is not connected to this library.`);
    if (stray !== undefined) throw new GalleyError('VALIDATION', `This test has no version "${stray.slice(0, 40)}".`);
    const ids = test.variants.map((v) => (input.externalIds?.[v.key] ?? (conn.id === test.connectionId ? v.externalId : undefined))?.trim() ?? ''), silent = test.variants.filter((_, i) => !ids[i]);
    if (silent.length) throw new GalleyError('VALIDATION', `Add the message ID for ${names(silent)}. Each version is its own message on ${conn.name}.`, { versions: silent.map((v) => v.key) });
    if (new Set(ids).size !== ids.length) throw new GalleyError('VALIDATION', 'Two versions have the same message ID, so they would get the same numbers. Give each version its own.');
    const connector = PROVIDERS[conn.provider as keyof typeof PROVIDERS]?.kind === 'email' ? emailConnector(toConfig(conn, env.SECRET_KEY)) : null;
    if (!connector?.pullMetrics) throw new GalleyError('VALIDATION', `${conn.name} doesn't report results to Galley. Read them there.`);
    const got = await connector.pullMetrics(ids).catch((e: unknown) => { throw upstream(e); }), syncedAt = new Date().toISOString();
    return db.transaction(async (tx) => {
      const now = await this.load(tx, actor, emailId, testId, true);
      if (now.updatedAt.getTime() !== test.updatedAt.getTime()) throw new GalleyError('VERSION_CONFLICT', 'Someone changed this test while the results were loading. Try again.');
      const variants = now.variants.map((v, i): AbTestVariant => ({ ...v, externalId: ids[i]!, metrics: { ...got[i]!, provider: conn.provider, source: conn.name, sandbox: conn.sandbox, syncedAt } }));
      const [saved] = await tx.update(t.abTests).set({ variants, connectionId: conn.id, status: 'running', updatedAt: new Date() }).where(eq(t.abTests.id, test.id)).returning();
      await audit(tx, actor, 'ab_test.metrics_synced', { type: 'email', id: emailId }, { testId, source: conn.name, provider: conn.provider, sandbox: conn.sandbox, versions: variants.map((v) => ({ key: v.key, externalId: v.externalId, sent: v.metrics!.sent, opens: v.metrics!.opens, clicks: v.metrics!.clicks })) });
      return this.view(saved!);
    });
  }

  /** Puts the chosen version's words into the email. It is a normal save, so the rules apply again and any approval has to be given again. */
  async use(actor: Actor, emailId: string, testId: string, saveVersion?: number): Promise<WriteResult> {
    if (actor.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'A person puts the winning version into the email, in Galley.');
    authorize(actor, 'email.edit');
    const row = await loadEmail(this.d.db, actor, emailId), test = await this.load(this.d.db, actor, emailId, testId), v = test.variants.find((x) => x.key === test.winnerKey);
    if (!v) throw new GalleyError('INVALID_STATE', 'Choose the winning version first.');
    const ops = this.changes(row.doc, v);
    if (!ops.length) throw new GalleyError('INVALID_STATE', `The email already says what ${v.label} says.`);
    return this.docs.write(actor, emailId, { ops, reason: `A/B test: ${test.name}`.slice(0, 300), ...(saveVersion !== undefined ? { saveVersion } : {}), ...(v.ai ? { ai: { how: 'matched', kind: 'ab_test', ...v.ai, matched: ops.length, sent: ops.length } } : {}) });
  }
}
