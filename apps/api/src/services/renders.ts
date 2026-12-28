import { and, eq } from 'drizzle-orm';
import { GalleyError, authorize, runQa, type Actor } from '@galley/governance';
import { compileVariants } from '@galley/compiler';
import { PROFILES, renderShots, stackedPdf } from '@galley/renderer';
import type { Deps } from '../deps.js';
import { t } from '../db/index.js';
import type { RenderItem } from '../db/schema.js';
import { newToken } from '../crypto.js';
import { audit } from './audit.js';
import { loadEmail, renderOptions } from './documents.js';
import { loadLibrary } from './library.js';
import { currentReview } from './reviews.js';

export type RenderRow = typeof t.renders.$inferSelect;
const DEFAULT = ['outlook-classic', 'gmail-web', 'gmail-android-dark', 'apple-mail-ios', 'apple-mail-ios-dark', 'yahoo-web'];
export const MAX_SHOTS = 120;

export class RenderService {
  constructor(private d: Deps) {}
  /** Queues captures for a saved email or for raw HTML, so CI systems can use this without a document. */
  async request(actor: Actor, input: { emailId?: string; html?: string; profileIds?: string[]; kind?: 'shots' | 'pdf' }): Promise<RenderRow> {
    authorize(actor, 'email.read', 'renders:write');
    const kind = input.kind ?? 'shots', profileIds = [...new Set(input.profileIds?.length ? input.profileIds : DEFAULT)];
    if (!input.emailId === !input.html) throw new GalleyError('VALIDATION', 'Send either an email id or HTML.');
    if (kind === 'pdf' && !input.emailId) throw new GalleyError('VALIDATION', 'A proof needs a saved email.');
    const bad = profileIds.find((p) => !PROFILES.some((x) => x.id === p));
    if (bad) throw new GalleyError('VALIDATION', `Unknown client profile "${bad}".`, { profiles: PROFILES.map((p) => p.id) });
    const row = await this.d.db.transaction(async (tx) => {
      const email = input.emailId ? await loadEmail(tx, actor, input.emailId) : null;
      if (email && kind === 'shots') {
        const n = compileVariants(email.doc, renderOptions(await loadLibrary(tx, actor, email.libraryId), this.d.env.API_URL)).length * profileIds.length;
        if (n > MAX_SHOTS) throw new GalleyError('VALIDATION', `That is ${n} captures; the limit is ${MAX_SHOTS}. Choose fewer clients.`);
      }
      // The document is captured now, so later edits can't change what a queued job renders.
      const [r] = await tx.insert(t.renders).values({ tenantId: actor.tenantId, emailId: email?.id ?? null, contentHash: email?.contentHash ?? null, kind, request: { profileIds, actor, ...(input.html ? { html: input.html } : { doc: email!.doc, libraryId: email!.libraryId, name: email!.name, saveVersion: email!.saveVersion }) }, shareToken: newToken('shr'), createdBy: actor.userId }).returning();
      await audit(tx, actor, kind === 'pdf' ? 'proof.requested' : 'render.requested', { type: email ? 'email' : 'render', id: email?.id ?? r!.id }, { renderId: r!.id, contentHash: email?.contentHash ?? null, ...(kind === 'shots' ? { profileIds } : {}) });
      return r!;
    });
    await this.d.queue.add('render', { id: row.id }, { attempts: 2, removeOnComplete: 200, removeOnFail: 200 });
    return row;
  }
  async get(actor: Actor, id: string): Promise<RenderRow> {
    authorize(actor, 'email.read', 'emails:read');
    const [r] = await this.d.db.select().from(t.renders).where(and(eq(t.renders.id, id), eq(t.renders.tenantId, actor.tenantId)));
    if (!r) throw new GalleyError('NOT_FOUND', 'Render not found.');
    if (r.emailId) await loadEmail(this.d.db, actor, r.emailId);
    return r;
  }
  private asset = async (url: string) => {
    const id = url.startsWith(`${this.d.env.API_URL}/a/`) ? url.slice(this.d.env.API_URL.length + 3) : null;
    if (!id) return null;
    const [a] = await this.d.db.select().from(t.assets).where(eq(t.assets.id, id));
    if (!a) return null;
    const o = await this.d.storage.get(a.objectKey);
    return { body: o.body, contentType: a.mime };
  };
  /** Runs in the worker. */
  async process(id: string): Promise<void> {
    const [r] = await this.d.db.update(t.renders).set({ status: 'running', error: null }).where(eq(t.renders.id, id)).returning();
    if (!r) return;
    const q = r.request as { profileIds: string[]; actor: Actor; html?: string; doc?: typeof t.emails.$inferSelect['doc']; libraryId?: string; name?: string; saveVersion?: number };
    try {
      const ctx = q.libraryId ? await loadLibrary(this.d.db, { tenantId: r.tenantId }, q.libraryId) : null, opt = ctx ? renderOptions(ctx, this.d.env.API_URL) : null;
      const variants = q.doc ? compileVariants(q.doc, opt!) : [{ key: 'html', label: 'HTML', rules: [], html: q.html! }];
      if (r.kind === 'pdf') {
        const qa = runQa(compileVariants(q.doc!, { ...opt!, annotate: true }), ctx!), review = r.emailId ? await currentReview(this.d.db, r.emailId) : null, same = review?.contentHash === r.contentHash;
        const pdf = await stackedPdf({
          title: q.name!, contentHash: r.contentHash!, assetResolver: this.asset,
          meta: [{ label: 'Library', value: ctx!.row.name }, { label: 'Language', value: q.doc!.lang }, { label: 'Subject', value: q.doc!.settings.subject }, { label: 'Preheader', value: q.doc!.settings.preheader }, { label: 'Version', value: String(q.saveVersion) }],
          variants: variants.map((v) => { const mine = qa.issues.filter((i) => i.variants.includes(v.label)), blocking = mine.filter((i) => i.severity === 'block').length; return { label: v.label, rules: v.rules, html: v.html, tracking: q.doc!.tracking, qa: { passed: blocking === 0, blocking, warnings: mine.length - blocking } }; }),
          approvals: same ? review!.stages.filter((s) => s.decision).map((s) => ({ stage: s.name, decision: s.decision === 'approved' ? 'Approved' : 'Changes requested', by: s.decidedByName ?? '', at: s.decidedAt!.toISOString() })) : [],
        });
        const key = `proofs/${id}.pdf`;
        await this.d.storage.put(key, pdf, 'application/pdf');
        await this.d.db.update(t.renders).set({ status: 'done', objectKey: key, finishedAt: new Date() }).where(eq(t.renders.id, id));
      } else {
        const items: RenderItem[] = [];
        for (const v of variants) for (const s of await renderShots(v.html, { profileIds: q.profileIds, assetResolver: this.asset })) {
          const objectKey = `renders/${id}/${items.length}.png`;
          await this.d.storage.put(objectKey, s.png, 'image/png');
          items.push({ profileId: s.profileId, label: s.label, variant: v.label, objectKey, width: s.width, height: s.height, removed: s.removed });
        }
        await this.d.db.update(t.renders).set({ status: 'done', items, finishedAt: new Date() }).where(eq(t.renders.id, id));
      }
    } catch (e) {
      await this.d.db.update(t.renders).set({ status: 'failed', error: 'The capture failed. Try again.', finishedAt: new Date() }).where(eq(t.renders.id, id));
      throw e;
    }
  }
}
