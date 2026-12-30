import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { canonicalJson, sha256 } from '@galley/ast';
import { GalleyError, assertLibrary, authorize, can, checkUrl, prohibitedTerms, type Actor, type Declined, type PolicyContext } from '@galley/governance';
import { partsFor, renderSignatureForContext, safeLink, type BannerOverride, type Signature } from '@galley/compiler';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import type { RuleMatch } from '../db/signatures.js';
import type { BannerReview, BannerSide, BannerStatus, LiveBanner } from '../db/v2.js';
import { audit } from './audit.js';
import { loadLibrary, type LibraryContext } from './library.js';
import { dispatchNotification } from './notifications.js';
import { matches, type Person } from './people-plan.js';
import { maySign } from './reviews.js';
import { asSigner, releaseOptions, today, type Release } from './signatures.js';

export type BannerRow = typeof t.signatureBanners.$inferSelect;
/** The copy being worked on. Empty fields are allowed until someone asks for approval. */
export interface BannerInput {
  name?: string; libraryId?: string; assetId?: string | null; alt?: string; url?: string;
  bAssetId?: string | null; bAlt?: string | null; bUrl?: string | null;
  from?: string | null; to?: string | null; targeting?: RuleMatch; utm?: string | null;
}
interface Draft { a: Omit<BannerSide, 'width' | 'height' | 'assetId'> & { assetId: string | null }; b: Draft['a'] | null; from: string | null; to: string | null; targeting: RuleMatch; utm: string | null }

const draftOf = (r: BannerRow): Draft => ({
  a: { assetId: r.imageAssetId, alt: r.altText, url: r.targetUrl },
  // The second version may lead to the same place, so an empty link means the first one's.
  b: r.variantBAssetId ? { assetId: r.variantBAssetId, alt: r.variantBAltText || r.altText, url: r.variantBTargetUrl || r.targetUrl } : null,
  from: r.fromDate, to: r.toDate, targeting: r.targeting, utm: r.utmCampaign,
});
/** Everything a customer sees and everyone it reaches. The name is only for the people here. */
export const bannerHash = (r: BannerRow): string => sha256(canonicalJson({ library: r.libraryId, ...draftOf(r) }));
const inside = (b: Pick<LiveBanner, 'from' | 'to'>, day: string) => (!b.from || day >= b.from) && (!b.to || day <= b.to);
/** Approved, switched on, and today is one of its days. */
export const isRunning = (r: Pick<BannerRow, 'status' | 'live'>, day = today()): boolean => r.status === 'active' && !!r.live && inside(r.live, day);

const plainElement = { guardrails: {} } as Parameters<typeof checkUrl>[2];
/** What the Brand Book says about a banner's words and links. */
function offBrand(sides: { alt: string; url: string }[], ctx: Pick<PolicyContext, 'brand' | 'library'>): Declined[] {
  const policy = { ...ctx, modules: [], channel: 'signature' } as unknown as PolicyContext;
  return sides.flatMap((x, i) => { const at = i ? 'second' : 'first'; return [...prohibitedTerms(x.alt, ctx.brand, `${at}.alt`), ...(x.url ? (safeLink(x.url) ? checkUrl(x.url, `${at}.url`, plainElement, policy) : [{ code: 'GUARDRAIL_VIOLATION' as const, rule: 'url-insecure', path: `${at}.url`, message: 'A banner has to lead to a public https address.', attempted: x.url }]) : [])]; });
}

const stamp = (d: Pick<Deps, 'env'>, parts: string[]) => createHmac('sha256', d.env.SECRET_KEY).update(`banner:${parts.join('\n')}`).digest('hex').slice(0, 16);
/** Half the people carry each version, and one person always carries the same one. */
const sideFor = (r: BannerRow, person: string): 'a' | 'b' => (r.live!.b && parseInt(sha256(`${r.id}:${person}`).slice(0, 2), 16) % 2 ? 'b' : 'a');

/**
 * The banner in one person's signature today, or null. Only a design whose approvers saw that it shows banners gets one, only
 * from its own library, and only while the banner still follows the Brand Book the design was released with.
 */
export async function bannerFor(d: Deps, db: Db | Tx, release: Release, person: Person, day = today()): Promise<BannerOverride | null> {
  const key = release.doc.signatureMeta?.bannerCampaignKey; if (!key) return null;
  const [design] = await db.select({ libraryId: t.emails.libraryId }).from(t.emails).where(eq(t.emails.id, release.emailId)); if (!design) return null;
  const any = key === 'any' || release.doc.modules.some((m) => m.key === key);
  const rows = await db.select().from(t.signatureBanners).where(and(eq(t.signatureBanners.tenantId, release.tenantId), eq(t.signatureBanners.libraryId, design.libraryId), eq(t.signatureBanners.status, 'active'), isNotNull(t.signatureBanners.live), ...(any ? [] : [eq(t.signatureBanners.id, key)])));
  const fits = rows.filter((r) => isRunning(r, day) && matches(r.live!.targeting, person) && !offBrand([r.live!.a, ...(r.live!.b ? [r.live!.b] : [])], release).length).sort((x, y) => y.live!.approvedAt.localeCompare(x.live!.approvedAt) || x.id.localeCompare(y.id))[0];
  if (!fits) return null;
  const v = sideFor(fits, person.id), side = v === 'b' ? fits.live!.b! : fits.live!.a, from = [person.facts.department ?? '', person.country ?? ''];
  const q = new URLSearchParams({ v, ...(from[0] ? { d: from[0] } : {}), ...(from[1] ? { c: from[1] } : {}), s: stamp(d, [fits.id, v, ...from]) }), at = `${d.env.API_URL.replace(/\/+$/, '')}/b/${fits.id}`, open = safeLink(`${at}/click?${q}`);
  // On an address only this computer can open there is nothing to count, so the picture and its link are used as they are.
  return { alt: side.alt, width: side.width, height: side.height, ...(open ? { imageUrl: `${at}/image?${q}`, targetUrl: open } : { imageUrl: `asset:${side.assetId}`, targetUrl: side.url }) };
}

/** `internal` is there only when the approved design leaves something out for colleagues, and names whose addresses count as theirs. */
export interface SentSignature extends Signature { internal?: Signature & { domains: string[] } }
/** What someone gets for a new message or an answer, with today's banner. Outlook and the mail relay both ask here, so they can't differ. */
export async function signatureToSend(d: Deps, db: Db | Tx, release: Release, person: Person, o: { reply?: boolean; email?: string } = {}): Promise<SentSignature> {
  const { doc } = release, reply = !!o.reply, day = today(), who = { ...asSigner(person), ...(o.email ? { email: o.email } : {}) }, rules = doc.signatureMeta?.internalRules, domains = rules?.internalDomains ?? [];
  const banner = reply ? null : await bannerFor(d, db, release, person, day), draw = (internal: boolean) => renderSignatureForContext(doc, who, day, { ...releaseOptions(release, d.env.API_URL), mode: reply ? 'compact' : 'full', internal, ...(banner ? { bannerOverride: banner } : {}) });
  const s = draw(false), inside = domains.length && (rules?.hideBanners || partsFor(doc, { reply, internal: true }).length !== partsFor(doc, { reply }).length) ? draw(true) : null;
  return inside?.html && inside.html !== s.html ? { ...s, internal: { domains, ...inside } } : s;
}

export class BannerService {
  constructor(private d: Deps) {}

  private async open(db: Db | Tx, actor: Actor, id: string, lock = false): Promise<BannerRow> {
    const q = db.select().from(t.signatureBanners).where(and(eq(t.signatureBanners.id, id), eq(t.signatureBanners.tenantId, actor.tenantId))), [row] = lock ? await q.for('update') : await q;
    if (!row || (row.libraryId && actor.libraryIds.length && !actor.libraryIds.includes(row.libraryId))) throw new GalleyError('NOT_FOUND', 'Banner not found.');
    return row;
  }
  private async sides(db: Db | Tx, row: BannerRow): Promise<{ a: BannerSide | null; b: BannerSide | null }> {
    const { a, b } = draftOf(row), ids = [a.assetId, b?.assetId].filter((x): x is string => !!x), found = new Map((ids.length ? await db.select().from(t.assets).where(and(eq(t.assets.tenantId, row.tenantId), inArray(t.assets.id, ids))) : []).map((x) => [x.id, x]));
    const full = (x: Draft['a'] | null): BannerSide | null => { const img = x?.assetId ? found.get(x.assetId) : undefined; return x && img ? { ...x, assetId: img.id, width: img.width, height: img.height } : null; };
    return { a: full(a), b: full(b) };
  }
  /** What is still needed before anyone can be asked to approve it. */
  private async missing(db: Db | Tx, row: BannerRow): Promise<string[]> {
    const x = await this.sides(db, row), d = draftOf(row);
    return [...(row.libraryId ? [] : ['a library']), ...(x.a ? [] : ['a picture from the gallery']), ...(d.a.alt.trim() ? [] : ['a description of the picture']), ...(d.a.url ? [] : ['a link']), ...(d.b && !x.b ? ['a picture for the second version'] : [])];
  }

  /** `waiting` keeps only those someone has been asked to approve. */
  async list(actor: Actor, waiting = false) {
    authorize(actor, 'signature.preview'); const { db } = this.d;
    const rows = (await db.select().from(t.signatureBanners).where(eq(t.signatureBanners.tenantId, actor.tenantId)).orderBy(desc(t.signatureBanners.updatedAt))).filter((r) => (!r.libraryId || !actor.libraryIds.length || actor.libraryIds.includes(r.libraryId)) && (!waiting || (r.review && !r.review.sentBack && r.review.hash === bannerHash(r) && r.live?.hash !== r.review.hash)));
    if (!rows.length) return [];
    const counts = await db.select({ id: t.signatureBannerEvents.bannerId, kind: t.signatureBannerEvents.kind, n: sql<number>`sum(${t.signatureBannerEvents.count})::int` }).from(t.signatureBannerEvents).where(inArray(t.signatureBannerEvents.bannerId, rows.map((r) => r.id))).groupBy(t.signatureBannerEvents.bannerId, t.signatureBannerEvents.kind), designs = await this.designs(actor);
    const libraries = new Map((await db.select().from(t.libraries).where(eq(t.libraries.tenantId, actor.tenantId))).map((l) => [l.id, l])), n = (id: string, kind: string) => counts.find((c) => c.id === id && c.kind === kind)?.n ?? 0;
    return Promise.all(rows.map(async (r) => ({ ...(await this.view(actor, r, r.libraryId ? libraries.get(r.libraryId) : undefined, designs)), loads: n(r.id, 'impression'), clicks: n(r.id, 'click') })));
  }
  /** The signatures that may show banners. Without one, an approved banner reaches nobody, and the screen says so. */
  private async designs(actor: Actor) {
    const rows = await this.d.db.select({ id: t.emails.id, name: t.emails.name, libraryId: t.emails.libraryId, status: t.emails.status, doc: t.emails.doc }).from(t.emails).where(and(eq(t.emails.tenantId, actor.tenantId), eq(t.emails.channel, 'signature'), eq(t.emails.archived, false), sql`${t.emails.doc}->'signatureMeta'->>'bannerCampaignKey' is not null`));
    return rows.map((e) => { const key = e.doc.signatureMeta!.bannerCampaignKey!; return { id: e.id, name: e.name, libraryId: e.libraryId, approved: e.status === 'approved' || e.status === 'deployed', only: key === 'any' || e.doc.modules.some((m) => m.key === key) ? null : key }; });
  }
  private async view(actor: Actor, r: BannerRow, lib: typeof t.libraries.$inferSelect | undefined, designs: Awaited<ReturnType<BannerService['designs']>>) {
    const hash = bannerHash(r), review = r.review?.hash === hash ? r.review : null, chain = lib?.config.approvalChain ?? [], next = review && !review.sentBack ? this.next(review, chain) : undefined;
    return {
      id: r.id, name: r.name, library: lib ? { id: lib.id, name: lib.name } : null, status: r.status, hash,
      image_asset_id: r.imageAssetId, alt_text: r.altText, target_url: r.targetUrl, variant_b_asset_id: r.variantBAssetId, variant_b_alt_text: r.variantBAltText, variant_b_target_url: r.variantBTargetUrl,
      from_date: r.fromDate, to_date: r.toDate, targeting: r.targeting, utm_campaign: r.utmCampaign,
      running: isRunning(r), missing: await this.missing(this.d.db, r),
      /** What signatures show, which can be older than the copy above. */
      live: r.live ? { same: r.live.hash === hash, asset_id: r.live.a.assetId, alt: r.live.a.alt, url: r.live.a.url, from: r.live.from, to: r.live.to, approved_at: r.live.approvedAt, signed: r.live.signed.map((s) => ({ stage: s.name, by: s.byName, at: s.at })) } : null,
      review: review ? { asked_by: review.byName, asked_at: review.at, sent_back: review.sentBack ? { stage: review.sentBack.name, by: review.sentBack.byName, note: review.sentBack.note } : null, stages: chain.map((s) => { const x = review.signed.find((y) => y.stage === s.key); return { key: s.key, name: s.name, signed_by: x?.byName ?? null, signed_at: x?.at ?? null, now: next?.key === s.key }; }) } : null,
      /** It is this person's turn to sign. */
      yours: !!next && next.role === actor.role && can(actor.role, 'review.decide') && ![review!.by, r.editedBy].includes(actor.userId),
      /** Signatures that show it, or will once they are approved. */
      shown_in: designs.filter((e) => e.libraryId === r.libraryId && (!e.only || e.only === r.id)).map(({ id, name, approved }) => ({ id, name, approved })),
      created_at: r.createdAt, updated_at: r.updatedAt,
    };
  }
  async get(actor: Actor, id: string) { authorize(actor, 'signature.preview'); const r = await this.open(this.d.db, actor, id), [lib] = r.libraryId ? await this.d.db.select().from(t.libraries).where(eq(t.libraries.id, r.libraryId)) : []; return this.view(actor, r, lib, await this.designs(actor)); }
  private next = (review: BannerReview, chain: LibraryContext['library']['approvalChain']) => chain.find((s) => !review.signed.some((x) => x.stage === s.key));

  // ---------- Working on one ----------
  async create(actor: Actor, b: BannerInput & { name: string; libraryId: string }) {
    authorize(actor, 'signature.people'); assertLibrary(actor, b.libraryId);
    const id = await this.d.db.transaction(async (tx) => {
      await loadLibrary(tx, actor, b.libraryId);
      const [row] = await tx.insert(t.signatureBanners).values({ tenantId: actor.tenantId, libraryId: b.libraryId, name: b.name, targetUrl: '', createdBy: actor.userId, editedBy: actor.userId }).returning();
      await this.write(tx, actor, row!, b); await audit(tx, actor, 'signature_banner.created', { type: 'signature_banner', id: row!.id }, { name: b.name }); return row!.id;
    });
    return this.get(actor, id);
  }
  /** Saves the working copy. An approved version keeps running, unchanged, until the new one has every signature too. */
  async update(actor: Actor, id: string, b: BannerInput) {
    authorize(actor, 'signature.people');
    await this.d.db.transaction(async (tx) => { const row = await this.open(tx, actor, id, true), changed = await this.write(tx, actor, row, b); if (changed.length) await audit(tx, actor, 'signature_banner.updated', { type: 'signature_banner', id }, { changed }); });
    return this.get(actor, id);
  }
  private async write(tx: Tx, actor: Actor, row: BannerRow, b: BannerInput): Promise<string[]> {
    const pick = <T>(v: T | undefined, old: T): T => (v === undefined ? old : v), clean = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || null);
    const next: BannerRow = {
      ...row, name: pick(b.name, row.name), libraryId: pick(b.libraryId, row.libraryId!), imageAssetId: pick(b.assetId, row.imageAssetId), altText: (b.alt ?? row.altText).trim(), targetUrl: (b.url ?? row.targetUrl).trim(),
      variantBAssetId: pick(b.bAssetId, row.variantBAssetId), variantBAltText: pick(clean(b.bAlt), row.variantBAltText), variantBTargetUrl: pick(clean(b.bUrl), row.variantBTargetUrl),
      fromDate: pick(b.from, row.fromDate), toDate: pick(b.to, row.toDate), targeting: pick(b.targeting, row.targeting), utmCampaign: pick(clean(b.utm), row.utmCampaign),
    };
    if (next.fromDate && next.toDate && next.fromDate > next.toDate) throw new GalleyError('VALIDATION', 'The end date is before the start date.');
    const { a, b: second } = await this.sides(tx, next); if ((next.imageAssetId && !a) || (next.variantBAssetId && !second)) throw new GalleyError('NOT_FOUND', 'That picture is not in the gallery.');
    const d = draftOf(next);
    if (next.libraryId) { const [first, ...more] = offBrand([d.a, ...(d.b ? [d.b] : [])], await loadLibrary(tx, actor, next.libraryId)); if (first) throw new GalleyError('GUARDRAIL_VIOLATION', first.message, { declined: [first, ...more] }); }
    const changed = (['name', 'libraryId', 'imageAssetId', 'altText', 'targetUrl', 'variantBAssetId', 'variantBAltText', 'variantBTargetUrl', 'fromDate', 'toDate', 'targeting', 'utmCampaign'] as const).filter((k) => canonicalJson(next[k] ?? null) !== canonicalJson(row[k] ?? null)); if (!changed.length) return [];
    const { name, libraryId, imageAssetId, altText, targetUrl, variantBAssetId, variantBAltText, variantBTargetUrl, fromDate, toDate, targeting, utmCampaign } = next;
    // Signatures given to the older copy go with it. Renaming changes nothing anyone signed.
    await tx.update(t.signatureBanners).set({ name, libraryId, imageAssetId, altText, targetUrl, variantBAssetId, variantBAltText, variantBTargetUrl, fromDate, toDate, targeting, utmCampaign, updatedAt: new Date(), ...(bannerHash(next) === bannerHash(row) ? {} : { review: null, editedBy: actor.userId }) }).where(eq(t.signatureBanners.id, row.id));
    return [...changed];
  }

  // ---------- Approval ----------
  /** Puts the banner in front of the same people who approve signatures in its library. */
  async ask(actor: Actor, id: string) {
    authorize(actor, 'signature.people');
    const { row, first } = await this.d.db.transaction(async (tx) => {
      const row = await this.open(tx, actor, id, true), hash = bannerHash(row), missing = await this.missing(tx, row);
      if (row.status === 'archived') throw new GalleyError('INVALID_STATE', 'This banner is archived.');
      if (missing.length) throw new GalleyError('VALIDATION', `Before anyone can approve this, it needs ${missing.join(', ')}.`, { missing });
      if (row.live?.hash === hash) throw new GalleyError('INVALID_STATE', 'This version is already approved.');
      if (row.review?.hash === hash && !row.review.sentBack) throw new GalleyError('INVALID_STATE', 'This version is already waiting for approval.');
      const ctx = await loadLibrary(tx, actor, row.libraryId!); this.follows(row, ctx);
      await tx.update(t.signatureBanners).set({ review: { hash, by: actor.userId, byName: actor.name, at: new Date().toISOString(), signed: [] }, updatedAt: new Date() }).where(eq(t.signatureBanners.id, id));
      await audit(tx, actor, 'signature_banner.review_requested', { type: 'signature_banner', id }, { hash, stages: ctx.library.approvalChain.map((s) => s.name) });
      return { row, first: ctx.library.approvalChain[0]!.name };
    });
    this.tell(actor, 'review_requested', `Banner to approve: ${row.name}`, `${actor.name} asked for approval of the signature banner “${row.name}”. Next: ${first}.`);
    return this.get(actor, id);
  }
  private follows(row: BannerRow, ctx: LibraryContext) { const d = draftOf(row), [first, ...more] = offBrand([d.a, ...(d.b ? [d.b] : [])], ctx); if (first) throw new GalleyError('RELEASE_BLOCKED', `The Brand Book does not allow this banner: ${first.message}`, { declined: [first, ...more] }); }
  /** `hash` is what the approver was looking at. The last signature puts exactly that version into signatures. */
  async decide(actor: Actor, id: string, o: { decision: 'approved' | 'changes_requested'; hash: string; note?: string | undefined }) {
    authorize(actor, 'review.decide');
    const done = await this.d.db.transaction(async (tx) => {
      const row = await this.open(tx, actor, id, true), hash = bannerHash(row), review = row.review;
      if (!review || review.sentBack || review.hash !== hash) throw new GalleyError('INVALID_STATE', 'Nobody has asked for this banner to be approved.');
      if (o.hash !== hash) throw new GalleyError('VERSION_CONFLICT', 'The banner changed since you opened it. Look at the current version.');
      const ctx = await loadLibrary(tx, actor, row.libraryId!), chain = ctx.library.approvalChain, stage = this.next(review, chain); if (!stage) throw new GalleyError('INVALID_STATE', 'Everyone has already signed this.');
      maySign({ id: actor.userId, role: actor.role }, { requestedBy: review.by }, { name: stage.name, role: stage.role as Actor['role'] });
      if (row.editedBy === actor.userId) throw new GalleyError('PERMISSION_DENIED', 'You made the last change to this banner, so someone else must decide it.');
      const at = new Date().toISOString(), note = o.note?.trim() ?? '';
      if (o.decision === 'changes_requested') {
        if (!note) throw new GalleyError('VALIDATION', 'Say what needs to change.');
        await tx.update(t.signatureBanners).set({ review: { ...review, sentBack: { name: stage.name, byName: actor.name, note, at } }, updatedAt: new Date() }).where(eq(t.signatureBanners.id, id));
      } else {
        this.follows(row, ctx);
        const signed = [...review.signed, { stage: stage.key, name: stage.name, by: actor.userId, byName: actor.name, at }], { a, b } = await this.sides(tx, row), whole = !this.next({ ...review, signed }, chain);
        if (!a || (row.variantBAssetId && !b)) throw new GalleyError('RELEASE_BLOCKED', 'A picture in this banner is no longer in the gallery.');
        const live: LiveBanner = { hash, a, b, from: row.fromDate, to: row.toDate, targeting: row.targeting, utm: row.utmCampaign, approvedAt: at, signed };
        await tx.update(t.signatureBanners).set({ review: { ...review, signed }, ...(whole ? { live, approvedHash: hash, status: row.status === 'draft' ? 'active' as const : row.status } : {}), updatedAt: new Date() }).where(eq(t.signatureBanners.id, id));
      }
      await audit(tx, actor, `signature_banner.${o.decision}`, { type: 'signature_banner', id }, { stage: stage.name, hash, ...(note ? { note } : {}) });
      return { row, stage: stage.name };
    });
    if (o.decision === 'approved') this.tell(actor, 'review_approved', `Banner approved: ${done.row.name}`, `${actor.name} signed “${done.row.name}” for ${done.stage}.`);
    else this.tell(actor, 'changes_requested', `Banner sent back: ${done.row.name}`, `${actor.name} asked for changes to “${done.row.name}”: ${o.note ?? ''}`);
    return this.get(actor, id);
  }
  private tell(actor: Actor, kind: 'review_requested' | 'review_approved' | 'changes_requested', title: string, summary: string) { void dispatchNotification(this.d, actor.tenantId, { kind, title, summary, url: `${this.d.env.WEB_URL}/signatures/banners`, fields: [] }).catch(() => undefined); }

  // ---------- Running ----------
  async set(actor: Actor, id: string, status: Exclude<BannerStatus, 'draft'>) {
    authorize(actor, 'signature.people');
    await this.d.db.transaction(async (tx) => {
      const row = await this.open(tx, actor, id, true); if (row.status === status) return;
      if (status !== 'archived' && !row.live) throw new GalleyError('INVALID_STATE', 'This banner needs its approvals before it can run.');
      await tx.update(t.signatureBanners).set({ status, updatedAt: new Date() }).where(eq(t.signatureBanners.id, id)); await audit(tx, actor, 'signature_banner.status_changed', { type: 'signature_banner', id }, { status });
    });
    return this.get(actor, id);
  }
  async remove(actor: Actor, id: string) {
    authorize(actor, 'signature.people');
    await this.d.db.transaction(async (tx) => { const row = await this.open(tx, actor, id, true); await tx.delete(t.signatureBanners).where(eq(t.signatureBanners.id, id)); await audit(tx, actor, 'signature_banner.deleted', { type: 'signature_banner', id }, { name: row.name }); });
  }
  async analytics(actor: Actor, id: string) {
    authorize(actor, 'signature.people'); const row = await this.open(this.d.db, actor, id), rows = await this.d.db.select().from(t.signatureBannerEvents).where(eq(t.signatureBannerEvents.bannerId, id));
    const tally = (list: typeof rows) => { const n = (kind: string) => list.filter((r) => r.kind === kind).reduce((x, r) => x + r.count, 0); return { loads: n('impression'), clicks: n('click') }; };
    const by = (pick: (r: (typeof rows)[number]) => string) => [...new Set(rows.map(pick))].filter(Boolean).sort().map((key) => ({ key, ...tally(rows.filter((r) => pick(r) === key)) }));
    return { banner_id: id, name: row.name, /** Nothing outside this computer can open an address only it knows. */ counted: !!safeLink(`${this.d.env.API_URL}/b/${id}/click`), totals: tally(rows), by_variant: { a: tally(rows.filter((r) => r.variant === 'a')), b: tally(rows.filter((r) => r.variant === 'b')) }, by_day: by((r) => r.day), by_department: by((r) => r.department), by_country: by((r) => r.country) };
  }

  // ---------- What mail readers load ----------
  /** The approved picture, or null while there is nothing to show. */
  async picture(id: string, q: BannerQuery): Promise<{ mime: string; body: Awaited<ReturnType<Deps['storage']['get']>>['body'] } | null> {
    const [row] = await this.d.db.select().from(t.signatureBanners).where(eq(t.signatureBanners.id, id)); if (!row || !isRunning(row)) return null;
    const v = q.v === 'b' && row.live!.b ? 'b' : 'a', side = v === 'b' ? row.live!.b! : row.live!.a, [asset] = await this.d.db.select().from(t.assets).where(and(eq(t.assets.id, side.assetId), eq(t.assets.tenantId, row.tenantId))); if (!asset) return null;
    await this.count(row, 'impression', v, q); return { mime: asset.mime, body: (await this.d.storage.get(asset.objectKey)).body };
  }
  /** Where the banner leads. Mail stays in inboxes, so a finished campaign's link still works. A paused one's does not. */
  async destination(id: string, q: BannerQuery): Promise<string | null> {
    const [row] = await this.d.db.select().from(t.signatureBanners).where(eq(t.signatureBanners.id, id)); if (!row?.live || (row.status !== 'active' && row.status !== 'archived')) return null;
    const v = q.v === 'b' && row.live.b ? 'b' : 'a', url = safeLink(v === 'b' ? row.live.b!.url : row.live.a.url); if (!url) return null;
    await this.count(row, 'click', v, q); const to = new URL(url); if (row.live.utm && !to.searchParams.has('utm_campaign')) to.searchParams.set('utm_campaign', row.live.utm); return to.toString();
  }
  /** Anyone can open these addresses, so a department or country counts only when Galley wrote it into the link. */
  private async count(row: BannerRow, kind: 'impression' | 'click', variant: 'a' | 'b', q: BannerQuery) {
    const want = Buffer.from(stamp(this.d, [row.id, q.v ?? 'a', q.d ?? '', q.c ?? ''])), got = Buffer.from(q.s ?? ''), ours = want.length === got.length && timingSafeEqual(want, got);
    await this.d.db.insert(t.signatureBannerEvents).values({ tenantId: row.tenantId, bannerId: row.id, kind, variant, department: ours ? q.d ?? '' : '', country: ours ? q.c ?? '' : '', day: today(), count: 1 }).onConflictDoUpdate({ target: [t.signatureBannerEvents.bannerId, t.signatureBannerEvents.kind, t.signatureBannerEvents.variant, t.signatureBannerEvents.department, t.signatureBannerEvents.country, t.signatureBannerEvents.day], set: { count: sql`${t.signatureBannerEvents.count} + 1` } });
  }
}
export interface BannerQuery { v?: 'a' | 'b' | undefined; d?: string | undefined; c?: string | undefined; s?: string | undefined }
