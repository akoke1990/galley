import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { GalleyError, assertLibrary, type Actor, type PolicyContext } from '@galley/governance';
import type { ModuleDef } from '@galley/ast';
import { t, type Db, type Tx } from '../db/index.js';

export type LibraryRow = typeof t.libraries.$inferSelect;
export interface LibraryContext extends PolicyContext { row: LibraryRow }

export async function latestModules(db: Db | Tx, tenantId: string, keys?: string[]): Promise<ModuleDef[]> {
  if (keys && !keys.length) return [];
  const rows = await db.selectDistinctOn([t.modules.key], { def: t.modules.def }).from(t.modules).where(and(eq(t.modules.tenantId, tenantId), eq(t.modules.status, 'published'), ...(keys ? [inArray(t.modules.key, keys)] : []))).orderBy(t.modules.key, desc(t.modules.version));
  return rows.map((r) => r.def);
}
export async function loadLibrary(db: Db | Tx, actor: Pick<Actor, 'tenantId'> & Partial<Actor>, idOrKey: string): Promise<LibraryContext> {
  const rows = await db.select().from(t.libraries).innerJoin(t.brandBooks, eq(t.brandBooks.id, t.libraries.brandBookId)).where(eq(t.libraries.tenantId, actor.tenantId));
  const hit = rows.find((r) => r.libraries.id === idOrKey || r.libraries.key === idOrKey);
  if (!hit) throw new GalleyError('NOT_FOUND', 'Library not found.');
  if (actor.libraryIds) assertLibrary(actor as Actor, hit.libraries.id);
  const order = (await db.select().from(t.libraryModules).where(eq(t.libraryModules.libraryId, hit.libraries.id)).orderBy(asc(t.libraryModules.position))).map((m) => m.moduleKey);
  const defs = new Map((await latestModules(db, actor.tenantId, order)).map((d) => [d.key, d]));
  return { row: hit.libraries, brand: hit.brand_books.data, library: hit.libraries.config, modules: order.flatMap((k) => defs.get(k) ?? []) };
}
export async function visibleSegmentSets(db: Db | Tx, tenantId: string, libraryId: string) {
  return (await db.select().from(t.segmentSets).where(eq(t.segmentSets.tenantId, tenantId)).orderBy(asc(t.segmentSets.name))).filter((s) => !s.libraryIds.length || s.libraryIds.includes(libraryId));
}
