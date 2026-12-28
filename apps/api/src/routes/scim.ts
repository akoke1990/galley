import { and, eq, isNull, lt, or } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { hashToken } from '../crypto.js';
import { t } from '../db/index.js';
import { directoryActor, type DirectoryActor } from '../services/directory.js';
import { MAX_PAGE, S, ScimFail, ScimService, workFacts } from '../services/scim.js';
import type { App, Services } from '../server.js';

const TYPE = 'application/scim+json';
const a = (name: string, type: string, description: string, o: Record<string, unknown> = {}) => ({ name, type, multiValued: false, description, required: false, caseExact: false, mutability: 'readWrite', returned: 'default', uniqueness: 'none', ...o });
const text = (name: string, description: string, o = {}) => a(name, 'string', description, o);
/** Only what Galley keeps. Anything else a directory sends is ignored. */
const SCHEMAS = [
  { id: S.user, name: 'User', description: 'A person in Galley', attributes: [
    text('userName', 'Unique sign-in name in the directory', { required: true, uniqueness: 'server' }), text('externalId', 'The directory’s own ID', { caseExact: true }), text('displayName', 'Name shown in Galley'),
    a('name', 'complex', 'Parts of the name', { subAttributes: [text('formatted', 'Full name'), text('givenName', 'First name'), text('familyName', 'Last name')] }),
    a('active', 'boolean', 'False switches the account off, and ends the person’s signature'), text('title', 'Job title, for signatures'),
    a('phoneNumbers', 'complex', 'Work and mobile numbers, for signatures', { multiValued: true, subAttributes: [text('value', 'Number'), text('type', 'work or mobile. Others are ignored', { canonicalValues: ['work', 'mobile'] })] }),
    a('addresses', 'complex', 'The office, for signatures. A home address is ignored', { multiValued: true, subAttributes: [text('formatted', 'Office name or full address'), text('streetAddress', 'Street'), text('locality', 'City'), text('region', 'State or region'), text('postalCode', 'Postal code'), text('country', 'Country'), text('type', 'Always work', { canonicalValues: ['work'] })] }),
    a('emails', 'complex', 'One work address', { multiValued: true, subAttributes: [text('value', 'Address'), text('type', 'Always work', { canonicalValues: ['work'] }), a('primary', 'boolean', 'Always true')] }),
    a('groups', 'complex', 'Groups the person is in', { multiValued: true, mutability: 'readOnly', subAttributes: [text('value', 'Group ID', { mutability: 'readOnly' }), text('display', 'Group name', { mutability: 'readOnly' }), a('$ref', 'reference', 'Group address', { mutability: 'readOnly', referenceTypes: ['Group'] })] })] },
  { id: S.group, name: 'Group', description: 'A group of people. The group map in Galley turns groups into roles', attributes: [
    text('displayName', 'Unique group name', { required: true, uniqueness: 'server' }), text('externalId', 'The directory’s own ID', { caseExact: true }),
    a('members', 'complex', 'People in the group', { multiValued: true, subAttributes: [text('value', 'Person ID', { mutability: 'immutable' }), text('display', 'Name', { mutability: 'readOnly' }), a('$ref', 'reference', 'Person address', { mutability: 'immutable', referenceTypes: ['User'] })] })] },
  { id: S.work, name: 'Enterprise User', description: 'Work details for signatures', attributes: [text('department', 'Department')] },
];

export async function scimRoutes(app: App, s: Services): Promise<void> {
  const { db, env } = s.d, base = `${env.API_URL.replace(/\/+$/, '')}/scim/v2`, svc = new ScimService(db, base, (tx, who, u) => s.employees.fromDirectory(tx, who, { ...u, work: workFacts(u.work) }));
  await app.register(async (plain) => {
    const x = plain.withTypeProvider<ZodTypeProvider>(), who = new WeakMap<FastifyRequest, DirectoryActor>(), me = (r: FastifyRequest) => who.get(r)!, tags = ['Directory sync (SCIM 2.0)'], doc = (summary: string) => ({ tags, summary });
    const send = (reply: FastifyReply, status: number, body: unknown) => reply.code(status).type(TYPE).send(JSON.stringify(body));
    const error = (reply: FastifyReply, status: number, detail: string, scimType?: string) => send(reply, status, { schemas: [S.error], status: String(status), ...(scimType ? { scimType } : {}), detail });
    for (const type of [TYPE, 'application/json']) { if (x.hasContentTypeParser(type)) x.removeContentTypeParser(type); x.addContentTypeParser(type, { parseAs: 'string' }, (_r, body, done) => { if (!String(body).trim()) return done(null, undefined); try { done(null, JSON.parse(String(body))); } catch { done(new ScimFail(400, 'The body is not valid JSON.', 'invalidSyntax')); } }); }
    x.setErrorHandler((e: Error & { statusCode?: number }, req, reply) => {
      if (e instanceof ScimFail) return error(reply, e.status, e.message, e.scimType);
      if (e.statusCode === 429) return error(reply, 429, 'Too many requests. Wait a moment and try again.');
      if (e.statusCode && e.statusCode < 500) return error(reply, e.statusCode, 'The request could not be read.', e.statusCode === 400 ? 'invalidValue' : undefined);
      req.log.error(e); return error(reply, 500, 'Something went wrong on our side. Try again.');
    });
    x.setNotFoundHandler((_q, reply) => error(reply, 404, 'There is nothing at this address.'));
    // Only a directory sync token opens these addresses, and it opens nothing else: every other route looks for its credentials elsewhere.
    x.addHook('preHandler', async (req, reply) => {
      const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1], [k] = bearer ? await db.select().from(t.scimTokens).where(and(eq(t.scimTokens.tokenHash, hashToken(bearer)), isNull(t.scimTokens.revokedAt))) : [];
      if (!k) { reply.header('www-authenticate', 'Bearer realm="Galley SCIM"'); throw new ScimFail(401, 'The directory sync token is missing, wrong or revoked.'); }
      who.set(req, directoryActor(k.tenantId, `SCIM token "${k.name}"`));
      await db.update(t.scimTokens).set({ lastUsedAt: new Date() }).where(and(eq(t.scimTokens.id, k.id), or(isNull(t.scimTokens.lastUsedAt), lt(t.scimTokens.lastUsedAt, new Date(Date.now() - 60_000)))));
    });

    const num = (v: string | undefined, or: number) => { if (v === undefined || v === '') return or; const n = Number(v); if (!Number.isInteger(n)) throw new ScimFail(400, 'startIndex and count must be whole numbers.', 'invalidValue'); return n; };
    const Query = z.object({ filter: z.string().max(2000), startIndex: z.string(), count: z.string(), attributes: z.string().max(2000), excludedAttributes: z.string().max(2000) }).partial(), Id = z.object({ id: z.string().max(100) });
    type Q = z.infer<typeof Query>;
    const paging = (q: Q) => ({ filter: q.filter, startIndex: Math.min(Math.max(num(q.startIndex, 1), 1), 1_000_000_000), count: Math.min(Math.max(num(q.count, 100), 0), MAX_PAGE) });
    const names = (v?: string) => (v ?? '').split(',').map((n) => n.trim().replace(/^urn:.*:/i, '').split('.')[0]!.toLowerCase()).filter(Boolean);
    const wantsMembers = (q: Q) => !names(q.excludedAttributes).includes('members') && (!names(q.attributes).length || names(q.attributes).includes('members'));
    const trim = <T extends object>(r: T, q: Q) => { const only = names(q.attributes), not = names(q.excludedAttributes); return only.length || not.length ? Object.fromEntries(Object.entries(r).filter(([k]) => ['schemas', 'id'].includes(k) || (only.length ? only.includes(k.toLowerCase()) : !not.includes(k.toLowerCase())))) : r; };
    const list = <T extends object>(r: { Resources: T[] }, q: Q) => ({ ...r, Resources: r.Resources.map((i) => trim(i, q)) });
    const created = (reply: FastifyReply, r: { meta: { location: string } }) => send(reply.header('location', r.meta.location), 201, r);

    x.get('/Users', { schema: { ...doc('List people'), querystring: Query } }, async (r, reply) => send(reply, 200, list(await svc.listUsers(me(r).tenantId, paging(r.query)), r.query)));
    x.post('/Users', { schema: doc('Add a person') }, async (r, reply) => created(reply, await svc.createUser(me(r), r.body)));
    x.get('/Users/:id', { schema: { ...doc('Read a person'), params: Id, querystring: Query } }, async (r, reply) => send(reply, 200, trim(await svc.getUser(me(r).tenantId, r.params.id), r.query)));
    x.put('/Users/:id', { schema: { ...doc('Replace a person'), params: Id } }, async (r, reply) => send(reply, 200, await svc.replaceUser(me(r), r.params.id, r.body)));
    x.patch('/Users/:id', { schema: { ...doc('Change a person'), params: Id } }, async (r, reply) => send(reply, 200, await svc.patchUser(me(r), r.params.id, r.body)));
    x.delete('/Users/:id', { schema: { ...doc('Switch a person off'), params: Id } }, async (r, reply) => { await svc.deleteUser(me(r), r.params.id); return reply.code(204).send(); });
    x.get('/Groups', { schema: { ...doc('List groups'), querystring: Query } }, async (r, reply) => send(reply, 200, list(await svc.listGroups(me(r).tenantId, { ...paging(r.query), members: wantsMembers(r.query) }), r.query)));
    x.post('/Groups', { schema: doc('Add a group') }, async (r, reply) => created(reply, await svc.createGroup(me(r), r.body)));
    x.get('/Groups/:id', { schema: { ...doc('Read a group'), params: Id, querystring: Query } }, async (r, reply) => send(reply, 200, trim(await svc.getGroup(me(r).tenantId, r.params.id, wantsMembers(r.query)), r.query)));
    x.put('/Groups/:id', { schema: { ...doc('Replace a group'), params: Id } }, async (r, reply) => send(reply, 200, await svc.replaceGroup(me(r), r.params.id, r.body)));
    x.patch('/Groups/:id', { schema: { ...doc('Change a group'), params: Id } }, async (r, reply) => { await svc.patchGroup(me(r), r.params.id, r.body); return reply.code(204).send(); });
    x.delete('/Groups/:id', { schema: { ...doc('Remove a group'), params: Id } }, async (r, reply) => { await svc.deleteGroup(me(r), r.params.id); return reply.code(204).send(); });

    const meta = (resourceType: string, path: string) => ({ resourceType, location: `${base}/${path}` });
    const fixed = (path: string, items: ({ id: string } & Record<string, unknown>)[], summary: string) => {
      x.get(`/${path}`, { schema: doc(summary) }, async (_r, reply) => send(reply, 200, { schemas: [S.list], totalResults: items.length, startIndex: 1, itemsPerPage: items.length, Resources: items }));
      x.get(`/${path}/:id`, { schema: { ...doc(`${summary}, one entry`), params: Id } }, async (r, reply) => { const i = items.find((y) => y.id === r.params.id); if (!i) throw new ScimFail(404, 'Not found.'); return send(reply, 200, i); });
    };
    fixed('Schemas', SCHEMAS.map((c) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'], ...c, meta: meta('Schema', `Schemas/${c.id}`) })), 'List schemas');
    fixed('ResourceTypes', [['User', 'Users', S.user], ['Group', 'Groups', S.group]].map(([id, path, schema]) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: id!, name: id, endpoint: `/${path}`, schema, schemaExtensions: id === 'User' ? [{ schema: S.work, required: false }] : [], meta: meta('ResourceType', `ResourceTypes/${id}`) })), 'List resource types');
    x.get('/ServiceProviderConfig', { schema: doc('What this service supports') }, async (_r, reply) => send(reply, 200, { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'], patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: MAX_PAGE }, changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false }, authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'A directory sync token made by a super admin in Galley', specUri: 'https://www.rfc-editor.org/rfc/rfc6750', primary: true }], meta: meta('ServiceProviderConfig', 'ServiceProviderConfig') }));
  }, { prefix: '/scim/v2' });
}
