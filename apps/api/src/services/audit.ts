import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, asc, desc, eq, gt, sql, type SQL } from 'drizzle-orm';
import { canonicalJson, sha256 } from '@galley/ast';
import type { Actor } from '@galley/governance';
import { t, type Db, type Tx } from '../db/index.js';

export const GENESIS = '0'.repeat(64);
type Row = typeof t.auditLog.$inferSelect;
export const entryHash = (r: Omit<Row, 'hash'>) => sha256(canonicalJson({ ...r }));

/** Appends inside the caller's transaction, so a change and its audit entry commit together or not at all. */
export async function audit(tx: Tx, actor: Pick<Actor, 'tenantId' | 'userId' | 'name' | 'via' | 'clientName'>, action: string, target: { type: string; id: string }, data: Record<string, unknown> = {}): Promise<void> {
  // One writer per tenant at a time; concurrent appends queue here instead of forking the chain.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`audit:${actor.tenantId}`}, 0))`);
  const [last] = await tx.select({ seq: t.auditLog.seq, hash: t.auditLog.hash }).from(t.auditLog).where(eq(t.auditLog.tenantId, actor.tenantId)).orderBy(desc(t.auditLog.seq)).limit(1);
  // Round-trip through JSON so the hashed value equals what Postgres returns later.
  const clean = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
  const row = { tenantId: actor.tenantId, seq: (last?.seq ?? 0) + 1, at: new Date().toISOString(), actorId: actor.userId, actorName: actor.name, via: actor.via === 'session' ? 'web' : `${actor.via}: ${actor.clientName ?? 'unknown'}`, action, targetType: target.type, targetId: target.id, data: clean, prevHash: last?.hash ?? GENESIS };
  const hash = entryHash(row), head = { seq: row.seq, hash };
  await tx.insert(t.auditLog).values({ ...row, hash });
  await tx.insert(t.auditHeads).values({ tenantId: actor.tenantId, ...head }).onConflictDoUpdate({ target: t.auditHeads.tenantId, set: head });
}

export interface ChainResult { valid: boolean; entries: number; head: string; brokenAt?: number; reason?: string }
export function verifyRows(rows: Row[], prev = GENESIS, seq = 0): ChainResult {
  for (const { hash, ...r } of rows) {
    if (r.seq !== seq + 1) return { valid: false, entries: seq, head: prev, brokenAt: seq + 1, reason: 'An entry is missing.' };
    if (r.prevHash !== prev) return { valid: false, entries: seq, head: prev, brokenAt: r.seq, reason: 'The link to the previous entry does not match.' };
    if (entryHash(r) !== hash) return { valid: false, entries: seq, head: prev, brokenAt: r.seq, reason: 'The entry was changed after it was written.' };
    prev = hash; seq = r.seq;
  }
  return { valid: true, entries: seq, head: prev };
}
export async function verifyChain(db: Db, tenantId: string): Promise<ChainResult> {
  // One snapshot, so an entry written while this runs is not mistaken for a missing one.
  return db.transaction((tx) => walk(tx, tenantId), { isolationLevel: 'repeatable read', accessMode: 'read only' });
}
async function walk(db: Tx, tenantId: string): Promise<ChainResult> {
  let state: ChainResult = { valid: true, entries: 0, head: GENESIS };
  for (;;) {
    const rows = await db.select().from(t.auditLog).where(and(eq(t.auditLog.tenantId, tenantId), gt(t.auditLog.seq, state.entries))).orderBy(asc(t.auditLog.seq)).limit(1000);
    if (!rows.length) {
      const [head] = await db.select().from(t.auditHeads).where(eq(t.auditHeads.tenantId, tenantId));
      if ((head?.seq ?? 0) !== state.entries || (head && head.hash !== state.head)) return { ...state, valid: false, brokenAt: state.entries + 1, reason: 'The newest entries are missing or were replaced.' };
      return state;
    }
    state = verifyRows(rows, state.head, state.entries);
    if (!state.valid) return state;
  }
}
/** Where the log stood at one moment. Whoever can change the database can rewrite the whole chain, but not a signed copy kept elsewhere. */
export interface Receipt { tenantId: string; seq: number; hash: string; entries: number; valid: boolean; anchoredAt: string }
export type ReceiptCheck = { genuine: false; reason: string } | { genuine: true; reason: null; anchoredAt: string; entries: number; /** Whether the log still says everything it said then. */ matches: boolean; /** Entries written since. */ since: number };
const receiptSeal = (key: string, r: Receipt) => createHmac('sha256', createHmac('sha256', key).update('galley-audit-receipt').digest()).update(canonicalJson(JSON.parse(JSON.stringify(r)))).digest();

export async function issueReceipt(db: Db, key: string, tenantId: string): Promise<Receipt & { signature: string }> {
  const c = await verifyChain(db, tenantId), r = { tenantId, seq: c.entries, hash: c.head, entries: c.entries, valid: c.valid, anchoredAt: new Date().toISOString() };
  return { ...r, signature: receiptSeal(key, r).toString('hex') };
}
export async function checkReceipt(db: Db, key: string, tenantId: string, given: Record<string, unknown>): Promise<ReceiptCheck> {
  // deploy/scripts/anchor-audit-head.sh keeps the same facts under its own names.
  const of = (...names: string[]) => names.map((n) => given[n]).find((x) => x !== undefined), signed = of('signature', 'server_signature');
  const r = { tenantId: of('tenantId', 'server_tenantId'), seq: of('seq', 'server_seq'), hash: of('hash', 'head'), entries: of('entries'), valid: of('valid'), anchoredAt: of('anchoredAt', 'server_anchoredAt') } as Receipt;
  const got = Buffer.from(typeof signed === 'string' && /^[0-9a-f]{64}$/i.test(signed) ? signed : '', 'hex'), want = receiptSeal(key, r);
  if (got.length !== want.length || !timingSafeEqual(got, want) || r.tenantId !== tenantId) return { genuine: false, reason: 'This workspace didn’t issue this receipt, or it was changed afterwards.' };
  const now = await verifyChain(db, tenantId), [entry] = await db.select({ hash: t.auditLog.hash }).from(t.auditLog).where(and(eq(t.auditLog.tenantId, tenantId), eq(t.auditLog.seq, r.seq)));
  const matches = (r.seq ? entry?.hash : GENESIS) === r.hash && (now.valid || now.brokenAt! > r.seq);
  return { genuine: true, reason: null, anchoredAt: r.anchoredAt, entries: r.entries, matches, since: Math.max(0, now.entries - r.seq) };
}
export async function listAudit(db: Db, tenantId: string, q: { targetId?: string; action?: string; limit: number; before?: number }) {
  const w: SQL[] = [eq(t.auditLog.tenantId, tenantId)];
  if (q.targetId) w.push(eq(t.auditLog.targetId, q.targetId));
  if (q.action) w.push(sql`${t.auditLog.action} like ${`${q.action}%`}`);
  if (q.before) w.push(sql`${t.auditLog.seq} < ${q.before}`);
  return db.select().from(t.auditLog).where(and(...w)).orderBy(desc(t.auditLog.seq)).limit(q.limit);
}
