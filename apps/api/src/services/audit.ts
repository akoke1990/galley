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
export async function listAudit(db: Db, tenantId: string, q: { targetId?: string; action?: string; limit: number; before?: number }) {
  const w: SQL[] = [eq(t.auditLog.tenantId, tenantId)];
  if (q.targetId) w.push(eq(t.auditLog.targetId, q.targetId));
  if (q.action) w.push(sql`${t.auditLog.action} like ${`${q.action}%`}`);
  if (q.before) w.push(sql`${t.auditLog.seq} < ${q.before}`);
  return db.select().from(t.auditLog).where(and(...w)).orderBy(desc(t.auditLog.seq)).limit(q.limit);
}
