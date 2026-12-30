import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { canonicalJson } from '@galley/ast';
import { buildEvidenceZip, compileVariants, exportText, renderApprovalRecordHtml, type EvidenceRecord } from '@galley/compiler';
import { GalleyError, authorize, checksThatRan, stripAnnotations, type Actor } from '@galley/governance';
import { renderEvidencePdf } from '@galley/renderer';
import type { Deps } from '../deps.js';
import { t } from '../db/index.js';
import { audit, verifyChain } from './audit.js';
import { loadEmail, renderOptions } from './documents.js';
import { loadLibrary } from './library.js';
import type { ReleaseService } from './release.js';
import { currentReview, type ReviewService } from './reviews.js';

const SCHEMA = 'galley.evidence.v2';
const print = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
export type FileResult = 'matches' | 'changed' | 'not_in_record' | 'not_given';
export type RecordCheck = { genuine: false; reason: string; record: null } | { genuine: true; reason: null; record: Pick<EvidenceRecord, 'issuedAt' | 'document' | 'approval'>; /** Null when the reader can't open the work any more. */ current: boolean | null; logMatches: boolean; files: { name: string; result: FileResult }[] };

/** Approval records: who approved this exact version, and what Galley's checks found, sealed with a key only this server holds. */
export class EvidenceService {
  constructor(private d: Deps, private reviews: ReviewService, private release: ReleaseService) {}

  /** The seal covers whatever is in the record, known or not, so nothing can be added to it either. */
  private seal(record: unknown): string {
    const key = createHmac('sha256', this.d.env.SECRET_KEY).update('galley-approval-record').digest();
    return createHmac('sha256', key).update(canonicalJson(JSON.parse(JSON.stringify(record)))).digest('hex');
  }

  async issue(actor: Actor, id: string, format: 'json' | 'pdf' | 'zip'): Promise<{ record: EvidenceRecord & { seal: string } } | { name: string; mime: string; body: Uint8Array }> {
    authorize(actor, 'email.read', 'emails:read');
    const log = await verifyChain(this.d.db, actor.tenantId);
    if (!log.valid) throw new GalleyError('RELEASE_BLOCKED', `The audit log has a break at entry ${log.brokenAt}, so Galley can’t vouch for this approval. Ask an admin to look at the audit log.`, { reasons: [log.reason] });
    // One snapshot: the approval, the rules and the HTML all have to belong to the same moment.
    const { facts, pages } = await this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, id), qa = await this.reviews.assertReleasable(tx, actor, row), review = (await currentReview(tx, id))!, ctx = await loadLibrary(tx, actor, row.libraryId);
      const [space] = await tx.select({ id: t.tenants.id, name: t.tenants.name }).from(t.tenants).where(eq(t.tenants.id, actor.tenantId));
      const [asker] = await tx.select({ name: t.users.name }).from(t.users).where(eq(t.users.id, review.requestedBy));
      const links = review.stages.flatMap((x) => (x.decidedBy?.startsWith('ext:') ? [x.decidedBy.slice(4)] : []));
      const guests = new Map(links.length ? (await tx.select({ id: t.externalReviewLinks.id, name: t.externalReviewLinks.reviewerName, host: t.users.name }).from(t.externalReviewLinks).leftJoin(t.users, eq(t.users.id, t.externalReviewLinks.createdBy)).where(and(inArray(t.externalReviewLinks.id, links), eq(t.externalReviewLinks.tenantId, actor.tenantId)))).map((g) => [`ext:${g.id}`, g]) : []);
      const versions = compileVariants(row.doc, renderOptions(ctx, this.d.env.API_URL, true));
      return {
        pages: versions.map((v, i) => ({ name: `as-reviewed/${i + 1}-${v.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'version'}.html`, body: stripAnnotations(v.html) })).concat(row.channel === 'email' ? [{ name: 'as-reviewed/text-version.txt', body: exportText(row.doc, renderOptions(ctx, this.d.env.API_URL)) }] : []),
        facts: {
          schemaVersion: SCHEMA, issuedAt: new Date().toISOString(), workspace: space!,
          document: { id: row.id, name: row.name, channel: row.channel, lang: row.lang, version: row.saveVersion, contentHash: row.contentHash, outputHash: review.outputHash },
          approval: {
            reviewId: review.id, requestedBy: asker?.name ?? null, requestedAt: review.createdAt.toISOString(),
            stages: review.stages.map((x) => { const g = guests.get(x.decidedBy ?? ''); return { stage: x.name, name: g?.name ?? x.decidedByName, invitedBy: g ? (g.host ?? null) : null, at: x.decidedAt!.toISOString(), note: x.note?.trim() || null }; }),
          },
          checks: { checkedAt: qa.checkedAt, versions: qa.variantsChecked, rules: checksThatRan(qa, { channel: row.channel, brand: ctx.brand, library: ctx.library, html: versions.map((v) => v.html) }) },
          auditLog: { entries: log.entries, head: log.head },
        },
      };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    const deployments = (await this.release.history(actor, id)).filter((x) => x.status === 'done' && x.contentHash === facts.document.contentHash).map((x) => ({ platform: x.connection, sandbox: x.sandbox, externalId: x.externalId, at: x.createdAt.toISOString(), readBack: x.detail.checked === true }));
    const draft = { ...facts, deployments }, pdf = format === 'json' ? null : await renderEvidencePdf(renderApprovalRecordHtml(draft), { title: `Approval record: ${facts.document.name}` });
    const files = [...pages, ...(pdf && format === 'zip' ? [{ name: 'approval-record.pdf', body: pdf }] : [])], record: EvidenceRecord = { ...draft, files: files.map((f) => ({ name: f.name, sha256: print(f.body) })) }, sealed = { ...record, seal: this.seal(record) };
    await this.d.db.transaction((tx) => audit(tx, actor, 'email.evidence_issued', { type: 'email', id }, { format, contentHash: facts.document.contentHash, version: facts.document.version }));
    if (format === 'json') return { record: sealed };
    const name = `${facts.document.name.replace(/[^\w.-]+/g, '-')}-approval-record`;
    return format === 'pdf' ? { name: `${name}.pdf`, mime: 'application/pdf', body: pdf! } : { name: `${name}.zip`, mime: 'application/zip', body: buildEvidenceZip(sealed, files) };
  }

  /** Whether this workspace issued a record and nothing in it has changed. Whether the approval still stands is a separate question with its own answer. */
  async check(actor: Actor, given: { record: Record<string, unknown>; files: { name: string; sha256: string }[] }): Promise<RecordCheck> {
    authorize(actor, 'email.read', 'emails:read');
    const no = (reason: string): RecordCheck => ({ genuine: false, reason, record: null }), { seal, ...rest } = given.record;
    if (rest.schemaVersion === 'galley.evidence.v1') return no('This comes from an older version of Galley. Anyone could have made its seal, so it proves nothing. Download a new record.');
    if (rest.schemaVersion !== SCHEMA) return no('This isn’t an approval record from Galley.');
    const want = Buffer.from(this.seal(rest), 'hex'), got = Buffer.from(typeof seal === 'string' && /^[0-9a-f]{64}$/i.test(seal) ? seal : '', 'hex'), r = rest as unknown as EvidenceRecord;
    if (got.length !== want.length || !timingSafeEqual(got, want) || r.workspace.id !== actor.tenantId) return no('This workspace didn’t issue this record, or it was changed afterwards.');
    const [entry] = await this.d.db.select({ hash: t.auditLog.hash }).from(t.auditLog).where(and(eq(t.auditLog.tenantId, actor.tenantId), eq(t.auditLog.seq, r.auditLog.entries)));
    const current = await this.d.db.transaction(async (tx) => { const row = await loadEmail(tx, actor, r.document.id); await this.reviews.assertReleasable(tx, actor, row); return (await currentReview(tx, row.id))!.id === r.approval.reviewId; }, { isolationLevel: 'repeatable read', accessMode: 'read only' }).catch((e: unknown) => { if (!(e instanceof GalleyError)) throw e; return e.code === 'NOT_FOUND' ? null : false; });
    const listed = new Map(r.files.map((f) => [f.name, f.sha256])), held = new Map(given.files.map((f) => [f.name, f.sha256.toLowerCase()]));
    return {
      genuine: true, reason: null, record: { issuedAt: r.issuedAt, document: r.document, approval: r.approval }, current, logMatches: entry?.hash === r.auditLog.head,
      files: [...r.files.map((f) => ({ name: f.name, result: (!held.has(f.name) ? 'not_given' : held.get(f.name) === f.sha256 ? 'matches' : 'changed') as FileResult })), ...[...held.keys()].filter((x) => !listed.has(x)).map((name) => ({ name, result: 'not_in_record' as const }))],
    };
  }
}
