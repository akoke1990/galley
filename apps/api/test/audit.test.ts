import { afterAll, beforeAll, expect, it } from 'vitest';
import { asc, eq, sql } from 'drizzle-orm';
import { t } from '../src/db/index.js';
import { audit, verifyChain, verifyRows } from '../src/services/audit.js';
import { world, type World } from './helpers.js';
let w: World; beforeAll(async () => { w = await world(); }, 60_000); afterAll(() => w?.close());
const rows = () => w.d.db.select().from(t.auditLog).where(eq(t.auditLog.tenantId, w.seeded.tenantId)).orderBy(asc(t.auditLog.seq));
const check = () => verifyChain(w.d.db, w.seeded.tenantId);

it('40 writers at once make one unbroken chain', async () => {
  const before = (await rows()).length;
  await Promise.all(Array.from({ length: 40 }, (_, i) => w.d.db.transaction((tx) => audit(tx, w.seeded.actors.admin!, 'test.append', { type: 'test', id: String(i) }, { i, nested: { b: 1, a: null } }))));
  expect(await check()).toMatchObject({ valid: true, entries: before + 40 });
});
it('the entry rolls back with the change it describes', async () => {
  const n = (await rows()).length;
  await w.d.db.transaction(async (tx) => { await audit(tx, w.seeded.actors.admin!, 'test.lost', { type: 'test', id: 'x' }); throw new Error('no'); }).catch(() => undefined);
  expect((await rows()).length).toBe(n); expect((await check()).valid).toBe(true);
});
it('the database refuses edits', async () => {
  for (const q of [sql`update audit_log set action = 'x'`, sql`delete from audit_log`, sql`truncate audit_log`]) await expect(w.d.db.execute(q)).rejects.toMatchObject({ cause: { message: expect.stringContaining('append-only') } });
});
it('every kind of tampering is found, even with the triggers off', async () => {
  const all = await rows(), at = 5, changed = (patch: object) => all.map((r, i) => (i === at - 1 ? { ...r, ...patch } : r));
  for (const patch of [{ data: { forged: true } }, { actorName: 'Someone else' }, { at: '2020-01-01T00:00:00.000Z' }, { action: 'review.approved' }, { targetId: 'other' }, { via: 'web2' }]) expect(verifyRows(changed(patch))).toMatchObject({ valid: false, brokenAt: at });
  expect(verifyRows(all.filter((_, i) => i !== at - 1)).valid).toBe(false);
  await w.d.db.execute(sql`alter table audit_log disable trigger user`);
  const last = all.at(-1)!;
  await w.d.db.execute(sql`delete from audit_log where seq = ${last.seq}`);
  expect(await check()).toMatchObject({ valid: false, brokenAt: last.seq, reason: 'The newest entries are missing or were replaced.' });
  await w.d.db.insert(t.auditLog).values(last); expect((await check()).valid).toBe(true);
  await w.d.db.execute(sql`update audit_log set data = '{"forged":true}' where seq = 3`);
  expect(await check()).toMatchObject({ valid: false, brokenAt: 3, reason: 'The entry was changed after it was written.' });
});
