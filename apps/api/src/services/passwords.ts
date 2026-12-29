import { and, eq, gt, ne } from 'drizzle-orm';
import { GalleyError, type Actor } from '@galley/governance';
import { checkPassword, hashPassword, hashToken, newToken } from '../crypto.js';
import { t, type Db, type Tx } from '../db/index.js';
import type { Env } from '../env.js';
import { audit } from './audit.js';
import { directoryActor, endAccess, lockPeople, passwordAllowed, type DirectoryActor, type UserRow } from './directory.js';

export const LINK_HOURS = 24;
const gone = () => new GalleyError('NOT_FOUND', 'This link has expired or was already used. Ask your admin for a new one.');
const workAccount = () => new GalleyError('PERMISSION_DENIED', 'Your company uses single sign-on. Sign in with your work account instead.', { reason: 'sso_required' });

/** Makes the one open link for a person. The token goes after a #, which browsers never send to a server, so it stays out of every log. */
export async function makeLink(tx: Tx, env: Env, who: DirectoryActor, u: UserRow): Promise<{ url: string; expires_at: Date }> {
  if (u.disabled) throw new GalleyError('INVALID_STATE', 'This person has no access. Give it back first.');
  if (!(await passwordAllowed(tx, u))) throw new GalleyError('INVALID_STATE', 'Your company requires work accounts, so a password would not work for this person.');
  const token = newToken('pwl'), expiresAt = new Date(Date.now() + LINK_HOURS * 3600_000), v = { tokenHash: hashToken(token), expiresAt, createdAt: new Date() };
  await tx.insert(t.passwordLinks).values({ userId: u.id, ...v }).onConflictDoUpdate({ target: t.passwordLinks.userId, set: v });
  await audit(tx, who, 'user.password_link', { type: 'user', id: u.id }, { name: u.name });
  return { url: `${new URL(env.WEB_URL).origin}/set-password#${token}`, expires_at: expiresAt };
}
export async function linkFor(db: Db, env: Env, a: Actor, userId: string) {
  // Someone at an unlocked computer could otherwise skip the current password.
  if (userId === a.userId) throw new GalleyError('VALIDATION', 'Change your own password from your account menu.');
  return db.transaction(async (tx) => { await lockPeople(tx, a.tenantId); const [u] = await tx.select().from(t.users).where(and(eq(t.users.id, userId), eq(t.users.tenantId, a.tenantId))); if (!u) throw new GalleyError('NOT_FOUND', 'Person not found.'); return makeLink(tx, env, a, u); });
}
/** For whoever runs the server, when the only super admin is locked out. */
export async function linkByEmail(db: Db, env: Env, email: string) {
  return db.transaction(async (tx) => { const [u] = await tx.select().from(t.users).where(eq(t.users.email, email.trim().toLowerCase())); if (!u) throw new GalleyError('NOT_FOUND', 'Nobody has that email address.'); return makeLink(tx, env, directoryActor(u.tenantId, 'server command'), u); });
}
export async function openLink(db: Db | Tx, token: string) {
  const [x] = await db.select({ u: t.users, company: t.tenants.name }).from(t.passwordLinks).innerJoin(t.users, eq(t.users.id, t.passwordLinks.userId)).innerJoin(t.tenants, eq(t.tenants.id, t.users.tenantId)).where(and(eq(t.passwordLinks.tokenHash, hashToken(token)), gt(t.passwordLinks.expiresAt, new Date())));
  if (!x || x.u.disabled) throw gone(); if (!(await passwordAllowed(db, x.u))) throw workAccount();
  return x;
}
export async function useLink(db: Db, token: string, password: string): Promise<void> {
  await openLink(db, token); const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    const { u } = await openLink(tx, token); await lockPeople(tx, u.tenantId);
    // Deleting is what makes it single use: of two requests with the same link, one gets the row.
    if (!(await tx.delete(t.passwordLinks).where(eq(t.passwordLinks.tokenHash, hashToken(token))).returning()).length) throw gone();
    const [n] = await tx.update(t.users).set({ passwordHash }).where(and(eq(t.users.id, u.id), eq(t.users.disabled, false))).returning(); if (!n) throw gone();
    await endAccess(tx, u.id);
    await audit(tx, { tenantId: u.tenantId, userId: u.id, name: u.name, via: 'session' }, 'user.password_set', { type: 'user', id: u.id }, { how: 'link' });
  });
}
export async function changePassword(db: Db, a: Actor, session: string, current: string, next: string): Promise<void> {
  if (a.via !== 'session') throw new GalleyError('PERMISSION_DENIED', 'Only you can change your password, in Galley.');
  const [u] = await db.select().from(t.users).where(eq(t.users.id, a.userId));
  if (!u?.passwordHash) throw new GalleyError('INVALID_STATE', 'You sign in with a work account, so there is no password to change.');
  if (!(await passwordAllowed(db, u))) throw workAccount();
  if (!(await checkPassword(current, u.passwordHash))) throw new GalleyError('VALIDATION', 'That is not your current password.');
  if (current === next) throw new GalleyError('VALIDATION', 'Choose a password you are not using now.');
  const passwordHash = await hashPassword(next);
  await db.transaction(async (tx) => {
    // Matching the old hash means two changes at once cannot both win.
    const [n] = await tx.update(t.users).set({ passwordHash }).where(and(eq(t.users.id, u.id), eq(t.users.passwordHash, u.passwordHash!), eq(t.users.disabled, false))).returning(); if (!n) throw new GalleyError('INVALID_STATE', 'Your password was just changed somewhere else. Sign in again.');
    await tx.delete(t.sessions).where(and(eq(t.sessions.userId, u.id), ne(t.sessions.tokenHash, hashToken(session))));
    await tx.delete(t.passwordLinks).where(eq(t.passwordLinks.userId, u.id));
    await audit(tx, a, 'user.password_set', { type: 'user', id: u.id }, { how: 'changed' });
  });
}
