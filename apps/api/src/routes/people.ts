import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { GalleyError, ROLES, authorize } from '@galley/governance';
import { reviewConnector } from '@galley/connectors';
import { hashPassword } from '../crypto.js';
import { t } from '../db/index.js';
import { audit } from '../services/audit.js';
import { endAccess, isLastSuperAdmin, lockPeople, syncPerson } from '../services/directory.js';
import { loadEmail } from '../services/documents.js';
import { loadLibrary } from '../services/library.js';
import { loadConnection, toConfig, upstream } from '../services/release.js';
import type { App, Services } from '../server.js';

const Id = z.object({ id: z.string() });
export function peopleRoutes(app: App, s: Services) {
  const { db, env } = s.d, tags = ['People and libraries'];
  const view = (u: typeof t.users.$inferSelect) => ({ id: u.id, name: u.name, email: u.email, role: u.role, library_ids: u.libraryIds, disabled: u.disabled, role_source: u.roleSource, disabled_by: u.disabledBy, has_password: !!u.passwordHash });
  app.get('/v1/users', { schema: { tags, summary: 'List people' } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'user.manage');
    const [rows, links, managed] = await Promise.all([db.select().from(t.users).where(eq(t.users.tenantId, a.tenantId)).orderBy(asc(t.users.name)), db.select({ id: t.ssoIdentities.userId, at: t.ssoIdentities.lastSignInAt }).from(t.ssoIdentities).where(eq(t.ssoIdentities.tenantId, a.tenantId)).orderBy(asc(t.ssoIdentities.lastSignInAt)), db.select({ id: t.scimUsers.userId }).from(t.scimUsers).where(and(eq(t.scimUsers.tenantId, a.tenantId), isNull(t.scimUsers.deletedAt)))]);
    const last = new Map(links.map((l) => [l.id, l.at])), scim = new Set(managed.map((m) => m.id));
    return { data: rows.map((u) => ({ ...view(u), sso_last_sign_in_at: last.get(u.id) ?? null, scim_managed: scim.has(u.id) })) };
  });
  app.post('/v1/users', { schema: { tags, summary: 'Add a person', body: z.object({ name: z.string().trim().min(1).max(100), email: z.email(), role: z.enum(ROLES), library_ids: z.array(z.string()).default([]), password: z.string().min(12).max(200) }) } }, async (req, reply) => {
    const a = await s.actor(req); authorize(a, 'user.manage'); const b = req.body, email = b.email.toLowerCase();
    for (const l of b.library_ids) await loadLibrary(db, a, l);
    const passwordHash = await hashPassword(b.password);
    return db.transaction(async (tx) => {
      const [u] = await tx.insert(t.users).values({ tenantId: a.tenantId, name: b.name, email, role: b.role, libraryIds: b.library_ids, passwordHash }).onConflictDoNothing().returning();
      if (!u) throw new GalleyError('VALIDATION', 'That email address already has an account.');
      await audit(tx, a, 'user.created', { type: 'user', id: u.id }, { name: u.name, role: u.role, libraries: u.libraryIds });
      return { data: view(u) };
    }).then((x) => reply.code(201).send(x));
  });
  app.patch('/v1/users/:id', { schema: { tags, summary: 'Change role, library access or status', params: Id, body: z.object({ role: z.enum(ROLES), library_ids: z.array(z.string()), disabled: z.boolean(), role_source: z.enum(['hand', 'directory']) }).partial().strict() } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'user.manage'); const b = req.body;
    for (const l of b.library_ids ?? []) await loadLibrary(db, a, l);
    return db.transaction(async (tx) => {
      await lockPeople(tx, a.tenantId);
      const [u] = await tx.select().from(t.users).where(and(eq(t.users.id, req.params.id), eq(t.users.tenantId, a.tenantId))).for('update');
      if (!u) throw new GalleyError('NOT_FOUND', 'Person not found.');
      if ((b.disabled || (b.role && b.role !== 'super_admin')) && await isLastSuperAdmin(tx, u)) throw new GalleyError('VALIDATION', 'Keep at least one active super admin who can sign in with a password.');
      const role = b.role ?? u.role, libraryIds = b.library_ids ?? u.libraryIds, moved = role !== u.role || JSON.stringify(libraryIds) !== JSON.stringify(u.libraryIds);
      if (b.role_source === 'directory' && (moved || role === 'super_admin')) throw new GalleyError('VALIDATION', role === 'super_admin' ? 'The directory never manages super admins.' : 'Either set the role here or leave it to the directory, not both.');
      // A role set by hand stays until someone gives it back to the directory.
      const next = { role, libraryIds, disabled: b.disabled ?? u.disabled, roleSource: b.role_source ?? (moved ? 'hand' as const : u.roleSource), disabledBy: b.disabled === undefined ? u.disabledBy : b.disabled ? 'hand' as const : null };
      let [n] = await tx.update(t.users).set(next).where(eq(t.users.id, u.id)).returning();
      if (b.disabled) await endAccess(tx, u.id);
      // Someone switched back on by hand is visible to the directory again.
      if (b.disabled === false) await tx.update(t.scimUsers).set({ deletedAt: null }).where(and(eq(t.scimUsers.userId, u.id), sql`not exists (select 1 from scim_users other where other.tenant_id = ${u.tenantId} and other.user_id <> ${u.id} and other.deleted_at is null and lower(other.user_name) = lower(${t.scimUsers.userName}))`));
      await audit(tx, a, 'user.updated', { type: 'user', id: u.id }, { name: u.name, from: { role: u.role, libraries: u.libraryIds, disabled: u.disabled, roleSource: u.roleSource }, to: { role, libraries: libraryIds, disabled: next.disabled, roleSource: next.roleSource } });
      if (b.role_source === 'directory') n = await syncPerson(tx, a, n!);
      return { data: view(n!) };
    });
  });
  app.post('/v1/libraries', { schema: { tags, summary: 'Create a library from an existing one', description: 'Copies rules, modules and the Brand Book, so the new library can change on its own.', body: z.object({ name: z.string().trim().min(1).max(100), key: z.string().regex(/^[a-z0-9_]{2,60}$/, 'Use lowercase letters, numbers and underscores'), region: z.string().max(100).default(''), copy_from: z.string() }) } }, async (req, reply) => {
    const a = await s.actor(req); authorize(a, 'brand.manage'); const b = req.body;
    return db.transaction(async (tx) => {
      const src = await loadLibrary(tx, a, b.copy_from);
      if ((await tx.select().from(t.libraries).where(and(eq(t.libraries.tenantId, a.tenantId), eq(t.libraries.key, b.key)))).length) throw new GalleyError('VALIDATION', 'A library with that key exists.');
      const [book] = await tx.insert(t.brandBooks).values({ tenantId: a.tenantId, name: b.name, data: { ...src.brand, name: b.name } }).returning();
      const [lib] = await tx.insert(t.libraries).values({ tenantId: a.tenantId, key: b.key, name: b.name, region: b.region, brandBookId: book!.id, config: src.library }).returning();
      const mods = await tx.select().from(t.libraryModules).where(eq(t.libraryModules.libraryId, src.row.id));
      if (mods.length) await tx.insert(t.libraryModules).values(mods.map((m) => ({ ...m, libraryId: lib!.id })));
      await audit(tx, a, 'library.created', { type: 'library', id: lib!.id }, { name: b.name, copiedFrom: src.row.name });
      return { data: { id: lib!.id, key: lib!.key, name: lib!.name } };
    }).then((x) => reply.code(201).send(x));
  });

  // External legal review: files the stacked PDF for the exact version under review.
  const rv = ['Review'];
  const filed = async (emailId: string) => (await db.select({ d: t.deployments, name: t.connections.name, provider: t.connections.provider, gone: t.connections.disconnectedAt }).from(t.deployments).innerJoin(t.connections, eq(t.connections.id, t.deployments.connectionId)).where(and(eq(t.deployments.emailId, emailId), eq(t.connections.provider, 'veeva'))).orderBy(desc(t.deployments.createdAt)).limit(1))[0];
  app.post('/v1/emails/:id/external-review', { schema: { tags: rv, summary: 'File the stacked PDF with an outside review system', params: Id, body: z.object({ connection_id: z.string() }) } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'review.request');
    const row = await loadEmail(db, a, req.params.id), conn = await loadConnection(db, a.tenantId, req.body.connection_id);
    if (conn.provider !== 'veeva') throw new GalleyError('VALIDATION', `${conn.name} does not receive proofs.`);
    const [pdf] = await db.select().from(t.renders).where(and(eq(t.renders.emailId, row.id), eq(t.renders.kind, 'pdf'), eq(t.renders.status, 'done'), eq(t.renders.contentHash, row.contentHash))).orderBy(desc(t.renders.createdAt)).limit(1);
    if (!pdf?.objectKey) throw new GalleyError('INVALID_STATE', 'Create a stacked PDF of the current version first.');
    const file = (await s.d.storage.get(pdf.objectKey)).body;
    let r: Awaited<ReturnType<ReturnType<typeof reviewConnector>['submit']>>;
    try { r = await reviewConnector(toConfig(conn, env.SECRET_KEY)).submit({ name: `${row.name} v${row.saveVersion}`, pdf: file }); } catch (e) { throw upstream(e); }
    return db.transaction(async (tx) => {
      const [d] = await tx.insert(t.deployments).values({ tenantId: a.tenantId, emailId: row.id, connectionId: conn.id, contentHash: row.contentHash, externalId: r.externalId, status: 'done', detail: { kind: 'external_review' }, createdBy: a.userId }).returning();
      await audit(tx, a, 'review.filed_externally', { type: 'email', id: row.id }, { connection: conn.name, externalId: r.externalId, contentHash: row.contentHash });
      return { data: d };
    });
  });
  app.get('/v1/emails/:id/external-review', { schema: { tags: rv, summary: 'Status in the outside review system', params: Id } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'email.read', 'emails:read'); const row = await loadEmail(db, a, req.params.id), f = await filed(row.id);
    if (!f?.d.externalId) return { data: null };
    if (f.gone) return { data: { connection: f.name, external_id: f.d.externalId, current: f.d.contentHash === row.contentHash, state: 'Connection removed', approved: false } };
    try { return { data: { connection: f.name, external_id: f.d.externalId, current: f.d.contentHash === row.contentHash, ...(await reviewConnector(toConfig(await loadConnection(db, a.tenantId, f.d.connectionId), env.SECRET_KEY)).status(f.d.externalId)) } }; } catch (e) { throw upstream(e); }
  });
}
