import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import type { Actor } from '@galley/governance';
import { t, type Db, type Tx } from '../db/index.js';
import type { GroupRule } from '../db/schema.js';
import { audit } from './audit.js';

/** What single sign-on and SCIM share: who gets which role, and what happens when someone leaves. */
export type UserRow = typeof t.users.$inferSelect;
export type SsoRow = typeof t.ssoConfigs.$inferSelect;
export type DirectoryActor = Pick<Actor, 'tenantId' | 'userId' | 'name' | 'via' | 'clientName'>;
export const directoryActor = (tenantId: string, how: string): DirectoryActor => ({ tenantId, userId: 'directory', name: 'Directory sync', via: 'service', clientName: how });

/** One change to people at a time per company. Otherwise two requests could each remove "the other" super admin. */
export const lockPeople = (tx: Tx, tenantId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`people:${tenantId}`}, 0))`);
export async function isLastSuperAdmin(tx: Tx, u: UserRow): Promise<boolean> {
  if (u.role !== 'super_admin' || u.disabled) return false;
  const others = await tx.select({ password: t.users.passwordHash }).from(t.users).where(and(eq(t.users.tenantId, u.tenantId), eq(t.users.role, 'super_admin'), eq(t.users.disabled, false), ne(t.users.id, u.id)));
  // While single sign-on is required, a super admin with a password is the only way back in, so the last one of those counts too.
  return !others.length || (!!u.passwordHash && !others.some((o) => o.password) && !!(await ssoConfig(tx, u.tenantId))?.required);
}
/** Ends sessions, assistant tokens, password links and sign-ins under way. Being disabled already blocks them; this keeps them from working again if the account is switched back on. */
export async function endAccess(tx: Tx, userId: string): Promise<void> {
  await tx.delete(t.sessions).where(eq(t.sessions.userId, userId));
  await tx.delete(t.passwordLinks).where(eq(t.passwordLinks.userId, userId));
  await tx.update(t.oauthTokens).set({ revokedAt: new Date() }).where(and(eq(t.oauthTokens.userId, userId), isNull(t.oauthTokens.revokedAt)));
  await tx.delete(t.oauthCodes).where(eq(t.oauthCodes.userId, userId));
  await tx.delete(t.oauthDevices).where(eq(t.oauthDevices.userId, userId));
}

export const ssoConfig = async (db: Db | Tx, tenantId: string): Promise<SsoRow | undefined> => (await db.select().from(t.ssoConfigs).where(eq(t.ssoConfigs.tenantId, tenantId)))[0];
/** With work accounts required, only super admins may use a password, as a way back in. */
export const passwordAllowed = async (db: Db | Tx, u: Pick<UserRow, 'role' | 'tenantId'>) => u.role === 'super_admin' || !(await ssoConfig(db, u.tenantId))?.required;
export interface Access { role: GroupRule['role']; libraryIds: string[]; rule: string | null }
/** The first rule in the list whose group the person is in. Nobody becomes a super admin here, whatever is stored. */
export function accessFor(c: Pick<SsoRow, 'groupMap' | 'defaultRole' | 'defaultLibraryIds'> | undefined, groups: string[]): Access {
  const mine = new Set(groups), hit = c?.groupMap.find((r) => mine.has(r.group)), a: Access = hit ? { role: hit.role, libraryIds: hit.library_ids, rule: hit.group } : { role: c?.defaultRole ?? 'viewer', libraryIds: c?.defaultLibraryIds ?? [], rule: null };
  return (a.role as string) === 'super_admin' ? { role: 'viewer', libraryIds: a.libraryIds, rule: null } : a;
}
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
/** Applies the group map. Super admins, and people whose role was set by hand, are left alone. */
export async function applyAccess(tx: Tx, who: DirectoryActor, u: UserRow, groups: string[], config?: SsoRow): Promise<UserRow> {
  if (u.role === 'super_admin' || u.roleSource !== 'directory') return u;
  const a = accessFor(config ?? (await ssoConfig(tx, u.tenantId)), groups);
  if (a.role === u.role && same(a.libraryIds, u.libraryIds)) return u;
  const [n] = await tx.update(t.users).set({ role: a.role, libraryIds: a.libraryIds }).where(eq(t.users.id, u.id)).returning();
  await audit(tx, who, 'user.updated', { type: 'user', id: u.id }, { name: u.name, group: a.rule, from: { role: u.role, libraries: u.libraryIds }, to: { role: a.role, libraries: a.libraryIds } });
  return n!;
}
/** A person's SCIM groups, by name and by the directory's own ID, since a rule may use either. */
export async function scimGroupsOf(tx: Tx, userId: string): Promise<string[]> {
  const rows = await tx.select({ name: t.scimGroups.displayName, ext: t.scimGroups.externalId }).from(t.scimMembers).innerJoin(t.scimGroups, eq(t.scimGroups.id, t.scimMembers.groupId)).where(eq(t.scimMembers.userId, userId));
  return rows.flatMap((r) => (r.ext ? [r.name, r.ext] : [r.name]));
}
/** SCIM groups win over the sign-in token once the directory has sent any group and manages this person. */
export async function scimDecides(tx: Tx, tenantId: string, userId: string): Promise<boolean> {
  const [[any], [managed]] = [await tx.select({ id: t.scimGroups.id }).from(t.scimGroups).where(eq(t.scimGroups.tenantId, tenantId)).limit(1), await tx.select({ id: t.scimUsers.userId }).from(t.scimUsers).where(and(eq(t.scimUsers.userId, userId), isNull(t.scimUsers.deletedAt)))];
  return !!any && !!managed;
}
export async function syncPerson(tx: Tx, who: DirectoryActor, u: UserRow): Promise<UserRow> {
  return (await scimDecides(tx, u.tenantId, u.id)) ? applyAccess(tx, who, u, await scimGroupsOf(tx, u.id)) : u;
}
/** After the map changes. People known only from sign-in tokens are updated when they next sign in. */
export async function syncEveryone(tx: Tx, who: DirectoryActor, tenantId: string): Promise<void> {
  const rows = await tx.select({ u: t.users }).from(t.users).innerJoin(t.scimUsers, eq(t.scimUsers.userId, t.users.id)).where(and(eq(t.users.tenantId, tenantId), eq(t.users.roleSource, 'directory'), isNull(t.scimUsers.deletedAt)));
  for (const { u } of rows) await syncPerson(tx, who, u);
}
export const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1).toLowerCase();
