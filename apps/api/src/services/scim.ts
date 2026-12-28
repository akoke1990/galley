import { and, asc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { canonicalJson } from '@galley/ast';
import { t, type Db, type Tx } from '../db/index.js';
import type { ScimWork } from '../db/schema.js';
import { audit } from './audit.js';
import { accessFor, applyAccess, domainOf, endAccess, isLastSuperAdmin, lockPeople, scimGroupsOf, ssoConfig, syncPerson, type DirectoryActor, type UserRow } from './directory.js';

/** SCIM 2.0 (RFC 7643 and 7644), as far as Microsoft Entra ID and Okta use it. Every write runs in one transaction and holds the company's people lock. */
export const S = { user: 'urn:ietf:params:scim:schemas:core:2.0:User', group: 'urn:ietf:params:scim:schemas:core:2.0:Group', work: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User', list: 'urn:ietf:params:scim:api:messages:2.0:ListResponse', patch: 'urn:ietf:params:scim:api:messages:2.0:PatchOp', error: 'urn:ietf:params:scim:api:messages:2.0:Error' } as const;
export type ScimType = 'uniqueness' | 'invalidFilter' | 'invalidValue' | 'invalidSyntax' | 'invalidPath' | 'noTarget' | 'mutability';
export class ScimFail extends Error { constructor(readonly status: number, message: string, readonly scimType?: ScimType) { super(message); } }
const bad = (m: string, type: ScimType = 'invalidValue') => new ScimFail(400, m, type);
const missing = (what: string) => new ScimFail(404, `${what} not found.`);
export const MAX_PAGE = 200;
type Obj = Record<string, unknown>;
type ScimRow = typeof t.scimUsers.$inferSelect;
type GroupRow = typeof t.scimGroups.$inferSelect;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEmail = (v: string) => v.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(v);

// ---------- Reading what directories send ----------
/** Attribute names ignore case, and may carry the core schema's full name in front. */
const attr = (path: string) => path.trim().replace(/^urn:ietf:params:scim:schemas:core:2\.0:(user|group):/i, '').replace(/^urn:ietf:params:scim:schemas:extension:enterprise:2\.0:user(?=$|:)/i, 'enterprise').toLowerCase();
/** Finds a key whatever its case. */
const field = (o: Obj, name: string): unknown => { const k = Object.keys(o).find((x) => x.toLowerCase() === name.toLowerCase()); return k === undefined ? undefined : o[k]; };
/** Entra may wrap a single value as [{ "value": x }]. */
const single = (v: unknown): unknown => (Array.isArray(v) && v.length === 1 ? single(v[0]) : isObj(v) && field(v, 'value') !== undefined ? field(v, 'value') : v);
/** undefined = not sent. null = cleared. */
function text(v: unknown, name: string): string | null | undefined {
  if (v === undefined) return undefined;
  const x = single(v); if (x === null || x === '') return null;
  if (typeof x !== 'string' || x.length > 320) throw bad(`${name} must be text of at most 320 characters.`);
  return x;
}
/** Entra sends "True" and "False" as text unless a compatibility flag is set. */
function flag(v: unknown): boolean | undefined {
  if (v === undefined || v === null) return undefined;
  const x = single(v); if (typeof x === 'boolean') return x;
  if (typeof x === 'string' && /^(true|false)$/i.test(x)) return x.toLowerCase() === 'true';
  throw bad('active must be true or false.');
}
/** The primary address, else the work one, else the first. */
function mainEmail(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  const list = (Array.isArray(v) ? v : v === null ? [] : [v]).map((x) => (typeof x === 'string' ? { value: x } : x)).filter(isObj), pick = list.find((x) => flag(field(x, 'primary')) === true) ?? list.find((x) => String(field(x, 'type')).toLowerCase() === 'work') ?? list[0];
  return pick ? text(field(pick, 'value'), 'emails.value') : null;
}

export interface Clause { attr: string; value: string }
/** `a eq "x"`, optionally joined with `and`. That is everything Entra and Okta send. */
export function parseFilter(f: string | undefined, allowed: string[]): Clause[] {
  if (!f?.trim()) return [];
  const out: Clause[] = []; let rest = f.trim();
  for (;;) {
    const m = /^([\w$:.-]+(?:\[[^\]]*\])?(?:\.\w+)?)\s+eq\s+("(?:[^"\\]|\\.)*"|[^\s"]+)(?:\s+and\s+(?=\S)|\s*$)/i.exec(rest);
    if (!m) throw bad('Only filters of the form `attribute eq "value"` are supported.', 'invalidFilter');
    const name = attr(m[1]!).replace(/\[.*\]/, ''); let value = m[2]!;
    if (!allowed.includes(name)) throw bad(`Filtering by ${m[1]} is not supported.`, 'invalidFilter');
    if (value.startsWith('"')) try { value = JSON.parse(value) as string; } catch { throw bad('The filter value is not valid.', 'invalidFilter'); }
    out.push({ attr: name, value }); rest = rest.slice(m[0].length);
    if (!rest) return out;
  }
}
interface Op { op: 'add' | 'replace' | 'remove'; path: string; filter: { attr: string; value: string } | null; sub: string; value: unknown }
/** Flattens a PATCH into one step per attribute, whether the attribute is in `path` or in the value. */
export function parsePatch(body: unknown): Op[] {
  const ops = isObj(body) ? field(body, 'Operations') : undefined;
  if (!Array.isArray(ops) || !ops.length) throw bad('Operations is missing.', 'invalidSyntax');
  if (ops.length > 1000) throw bad('Send at most 1000 operations at a time.');
  const step = (op: Op['op'], path: string, value: unknown): Op => {
    const m = /^([^[\]]+)(?:\[\s*([\w$.]+)\s+eq\s+("(?:[^"\\]|\\.)*"|[^\s"\]]+)\s*\])?(?:\.([\w$]+))?$/i.exec(path.trim());
    if (!m) throw bad(`The path ${path.slice(0, 100)} is not supported.`, 'invalidPath');
    let v = m[3]; if (v?.startsWith('"')) try { v = JSON.parse(v) as string; } catch { throw bad('The path is not valid.', 'invalidPath'); }
    return { op, path: attr(m[1]!), filter: m[2] ? { attr: m[2].toLowerCase(), value: v! } : null, sub: (m[4] ?? '').toLowerCase(), value };
  };
  return ops.flatMap((o: unknown): Op[] => {
    if (!isObj(o)) throw bad('An operation is not valid.', 'invalidSyntax');
    const op = String(field(o, 'op')).toLowerCase() as Op['op'], path = field(o, 'path'), value = field(o, 'value');
    if (!['add', 'replace', 'remove'].includes(op)) throw bad('op must be add, replace or remove.', 'invalidSyntax');
    if (typeof path === 'string' && path.trim()) return [step(op, path, value)];
    if (op === 'remove') throw bad('A remove operation needs a path.', 'noTarget');
    if (!isObj(value)) throw bad('Without a path, the value must be an object.');
    // Okta sends { id, displayName }. Attributes of extensions Galley does not know, which have a full schema name, are not kept.
    return Object.entries(value).filter(([k]) => !/^(id|schemas|meta)$/i.test(k) && attr(k).indexOf('urn:') !== 0).map(([k, v]) => step(op, k, v));
  });
}

// ---------- People ----------
interface Want { userName?: string; externalId?: string | null; displayName?: string | null; givenName?: string | null; familyName?: string | null; formattedName?: string | null; email?: string; active?: boolean; work?: Work }
type Work = { [K in keyof ScimWork]?: string | null };
// ---------- Work details, for signatures ----------
const PLACE: Record<string, keyof ScimWork> = { formatted: 'formatted', streetaddress: 'street', locality: 'city', region: 'region', postalcode: 'postal', country: 'country' };
/** Entries of one kind. Home, fax and other entries are dropped here and never stored. */
const ofType = (v: unknown, type: string) => (Array.isArray(v) ? v : isObj(v) ? [v] : []).filter(isObj).find((x) => String(field(x, 'type') ?? (type === 'work' ? 'work' : '')).toLowerCase() === type);
const placeFrom = (v: unknown): Work => { const a = ofType(v, 'work'); return Object.fromEntries(Object.entries(PLACE).map(([k, to]) => [to, (a && text(Object.entries(a).find(([x]) => x.toLowerCase() === k)?.[1], `addresses.${k}`)) ?? null])); };
const phonesFrom = (v: unknown): Work => ({ phone: text(field(ofType(v, 'work') ?? {}, 'value'), 'phoneNumbers.value') ?? null, mobile: text(field(ofType(v, 'mobile') ?? {}, 'value'), 'phoneNumbers.value') ?? null });
function workFrom(body: Obj): Work {
  const out: Work = {}, title = text(field(body, 'title'), 'title'), ext = field(body, S.work), phones = field(body, 'phoneNumbers'), places = field(body, 'addresses');
  if (title !== undefined) out.title = title;
  if (isObj(ext)) { const d = text(field(ext, 'department'), 'department'); if (d !== undefined) out.department = d; }
  return { ...out, ...(phones === undefined ? {} : phonesFrom(phones)), ...(places === undefined ? {} : placeFrom(places)) };
}
/**
 * What a signature can use. Entra fills `formatted` with the name of the office and sends the address in parts, while other
 * directories put the whole address there, so a short line without digits or commas is read as an office name.
 */
export function workFacts(w: ScimWork): Partial<Record<'title' | 'department' | 'phone' | 'mobile' | 'office' | 'address' | 'country', string>> {
  const parts = [w.street, w.city, [w.region, w.postal].filter(Boolean).join(' ')].filter(Boolean).join(', '), line = w.formatted?.replace(/\s*\n\s*/g, ', ') ?? '', isName = !!line && line.length <= 80 && !/[\d,]/.test(line);
  return { title: w.title ?? '', department: w.department ?? '', phone: w.phone ?? '', mobile: w.mobile ?? '', office: isName ? line : '', address: parts || (isName ? '' : line), country: w.country ?? '' };
}
const defined = <T extends Obj>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
function wantFrom(body: unknown): Want {
  if (!isObj(body)) throw bad('The body must be a user.', 'invalidSyntax');
  const n = field(body, 'name'), name = isObj(n) ? n : {}, userName = text(field(body, 'userName'), 'userName'), email = mainEmail(field(body, 'emails'));
  if (userName === null) throw bad('userName is required.');
  return defined({ userName, externalId: text(field(body, 'externalId'), 'externalId'), displayName: text(field(body, 'displayName'), 'displayName'), givenName: text(field(name, 'givenName'), 'name.givenName'), familyName: text(field(name, 'familyName'), 'name.familyName'), formattedName: text(field(name, 'formatted'), 'name.formatted'), email: email ?? undefined, active: flag(field(body, 'active')), work: workFrom(body) }) as Want;
}
function wantFromPatch(body: unknown): Want {
  const w: Want = {}, clear = <T,>(op: Op, v: T) => (op.op === 'remove' ? null : v);
  const NAME: Record<string, 'givenName' | 'familyName' | 'formattedName'> = { givenname: 'givenName', familyname: 'familyName', formatted: 'formattedName' };
  const email = (v: string | null | undefined) => { if (!v) throw bad('A person needs an email address.', 'mutability'); w.email = v; };
  for (const o of parsePatch(body)) {
    const [head, dot] = o.path.split('.') as [string, string | undefined], sub = o.sub || dot || '';
    if (head === 'active') { if (o.op === 'remove') throw bad('active cannot be removed.', 'mutability'); const v = flag(o.value); if (v === undefined) throw bad('active must be true or false.'); w.active = v; }
    else if (head === 'username') { const v = clear(o, text(o.value, 'userName')); if (!v) throw bad('userName is required.', o.op === 'remove' ? 'mutability' : 'invalidValue'); w.userName = v; }
    else if (head === 'externalid') w.externalId = clear(o, text(o.value, 'externalId') ?? null);
    else if (head === 'displayname') w.displayName = clear(o, text(o.value, 'displayName') ?? null);
    else if (head === 'title') (w.work ??= {}).title = clear(o, text(o.value, 'title') ?? null);
    else if (o.path === 'enterprise:department') (w.work ??= {}).department = clear(o, text(o.value, 'department') ?? null);
    else if (o.path === 'enterprise') { const d = isObj(o.value) ? text(field(o.value, 'department'), 'department') : undefined; if (o.op === 'remove') (w.work ??= {}).department = null; else if (d !== undefined) (w.work ??= {}).department = d; }
    else if (head === 'phonenumbers') {
      const type = o.filter?.attr === 'type' ? o.filter.value.toLowerCase() : null, k = type === 'work' ? 'phone' as const : type === 'mobile' ? 'mobile' as const : null;
      if (!o.filter && !sub) w.work = { ...w.work, ...(o.op === 'remove' ? { phone: null, mobile: null } : o.op === 'add' ? Object.fromEntries(Object.entries(phonesFrom(o.value)).filter(([, v]) => v)) : phonesFrom(o.value)) };
      else if (k && (!sub || sub === 'value')) (w.work ??= {})[k] = clear(o, text(isObj(o.value) ? field(o.value, 'value') : o.value, 'phoneNumbers.value') ?? null);
    }
    else if (head === 'addresses') {
      const mine = !o.filter || (o.filter.attr === 'type' && o.filter.value.toLowerCase() === 'work'), part = PLACE[sub];
      if (mine && !sub) w.work = { ...w.work, ...(o.op === 'remove' ? Object.fromEntries(Object.values(PLACE).map((k) => [k, null])) : placeFrom(o.value)) };
      else if (mine && part) (w.work ??= {})[part] = clear(o, text(o.value, `addresses.${sub}`) ?? null);
    }
    else if (head === 'name') { if (sub) { const k = NAME[sub]; if (k) w[k] = clear(o, text(o.value, `name.${sub}`) ?? null); } else if (isObj(o.value)) for (const [k, v] of Object.entries(o.value)) { const n = NAME[k.toLowerCase()]; if (n) w[n] = text(v, `name.${k}`) ?? null; } }
    else if (head === 'emails') {
      // Galley keeps one address. Changes to a home or other address are not about it.
      const main = !o.filter || (o.filter.attr === 'type' && o.filter.value.toLowerCase() === 'work') || (o.filter.attr === 'primary' && o.filter.value.toLowerCase() === 'true');
      if (main && (!sub || sub === 'value')) email(o.op === 'remove' ? null : sub || o.filter ? text(o.value, 'emails.value') : mainEmail(o.value));
    }
  }
  return w;
}
const nameOf = (x: Pick<ScimRow, 'displayName' | 'formattedName' | 'givenName' | 'familyName' | 'userName'>) => x.displayName ?? x.formattedName ?? ([x.givenName, x.familyName].filter(Boolean).join(' ') || x.userName);

/** A directory's own ways of saying where someone works, merged with what was there. A cleared detail is removed. */
const mergeWork = (old: ScimWork, w?: Work): ScimWork => Object.fromEntries(Object.entries({ ...old, ...w }).filter(([, v]) => v)) as ScimWork;
/** Refuses an address that another person here, or another company, already has. The message does not say which. */
async function assertEmailFree(tx: Tx, tenantId: string, email: string, self?: string) {
  const [u] = await tx.select({ id: t.users.id }).from(t.users).where(and(eq(t.users.email, email), ...(self ? [ne(t.users.id, self)] : []))), [d] = await tx.select().from(t.ssoDomains).where(eq(t.ssoDomains.domain, domainOf(email)));
  if (u || (d && d.tenantId !== tenantId)) throw new ScimFail(409, 'That email address is already in use.', 'uniqueness');
}
async function assertUserNameFree(tx: Tx, tenantId: string, userName: string, self?: string) {
  const [x] = await tx.select({ id: t.users.id }).from(t.users).leftJoin(t.scimUsers, eq(t.scimUsers.userId, t.users.id)).where(and(eq(t.users.tenantId, tenantId), isNull(t.scimUsers.deletedAt), sql`lower(coalesce(${t.scimUsers.userName}, ${t.users.email})) = ${userName.toLowerCase()}`, ...(self ? [ne(t.users.id, self)] : [])));
  if (x) throw new ScimFail(409, 'That userName is already in use.', 'uniqueness');
}
async function load(tx: Tx, tenantId: string, id: string): Promise<{ u: UserRow; x: ScimRow | null }> {
  const [r] = await tx.select().from(t.users).leftJoin(t.scimUsers, eq(t.scimUsers.userId, t.users.id)).where(and(eq(t.users.id, id), eq(t.users.tenantId, tenantId)));
  if (!r || r.scim_users?.deletedAt) throw missing('User');
  return { u: r.users, x: r.scim_users };
}
async function setActive(tx: Tx, who: DirectoryActor, u: UserRow, active: boolean): Promise<UserRow> {
  // Someone switched off by hand stays off, and only a person can switch a super admin back on.
  if (active === !u.disabled || (active && (u.disabledBy !== 'directory' || u.role === 'super_admin'))) return u;
  if (!active && await isLastSuperAdmin(tx, u)) throw new ScimFail(403, 'This is the last active super admin in Galley. Make someone else a super admin first.');
  const [n] = await tx.update(t.users).set({ disabled: !active, disabledBy: active ? null : 'directory' }).where(eq(t.users.id, u.id)).returning();
  if (!active) await endAccess(tx, u.id);
  await audit(tx, who, 'user.updated', { type: 'user', id: u.id }, { name: u.name, from: { disabled: u.disabled }, to: { disabled: !active } });
  return n!;
}
async function change(tx: Tx, who: DirectoryActor, u: UserRow, x: ScimRow | null, w: Want): Promise<void> {
  const old = x ?? { userName: u.email, externalId: null, displayName: null, givenName: null, familyName: null, formattedName: null, work: {} }, work = mergeWork(old.work, w.work), worked = canonicalJson(work) !== canonicalJson(old.work), next = { userName: w.userName ?? old.userName, externalId: w.externalId === undefined ? old.externalId : w.externalId, displayName: w.displayName === undefined ? old.displayName : w.displayName, givenName: w.givenName === undefined ? old.givenName : w.givenName, familyName: w.familyName === undefined ? old.familyName : w.familyName, formattedName: w.formattedName === undefined ? old.formattedName : w.formattedName };
  if (next.userName.toLowerCase() !== old.userName.toLowerCase()) await assertUserNameFree(tx, u.tenantId, next.userName, u.id);
  // Where the directory uses the address as the user name and sends no other, a new user name is a new address.
  let email = (w.email ?? (u.email === old.userName.toLowerCase() && isEmail(next.userName) ? next.userName : u.email)).toLowerCase();
  // Whoever holds a super admin's address can sign in as them, so the directory cannot move it.
  if (u.role === 'super_admin') email = u.email;
  if (email !== u.email) { if (!isEmail(email)) throw bad('That is not a valid email address.'); await assertEmailFree(tx, u.tenantId, email, u.id); }
  const named = (['displayName', 'givenName', 'familyName', 'formattedName'] as const).some((k) => next[k] !== old[k]), name = named ? nameOf(next) : u.name;
  const touched = named || (['userName', 'externalId'] as const).some((k) => next[k] !== old[k]);
  if (!x || touched || worked || email !== u.email) await tx.insert(t.scimUsers).values({ userId: u.id, tenantId: u.tenantId, ...next, work }).onConflictDoUpdate({ target: t.scimUsers.userId, set: { ...next, work, updatedAt: new Date() } });
  if (name !== u.name || email !== u.email) await tx.update(t.users).set({ name, email }).where(eq(t.users.id, u.id));
  const from = { name: u.name, email: u.email, ...old }, to = { name, email, ...next }, pick = (o: typeof from | typeof to) => Object.fromEntries((['name', 'email', 'userName', 'externalId', 'displayName', 'givenName', 'familyName', 'formattedName'] as const).filter((k) => from[k] !== to[k]).map((k) => [k, o[k]]));
  if (Object.keys(pick(to)).length) await audit(tx, who, 'user.updated', { type: 'user', id: u.id }, { name, from: pick(from), to: pick(to) });
  if (w.active !== undefined) await setActive(tx, who, { ...u, name, email }, w.active);
}

export class ScimService {
  constructor(private db: Db, private base: string, /** Told about every person the directory adds or changes, inside the same transaction. */ private onPerson: (tx: Tx, who: DirectoryActor, u: { id: string; email: string; name: string; active: boolean; work: ScimWork }) => Promise<void> = async () => {}) {}
  private async tell(tx: Tx, who: DirectoryActor, id: string, gone = false) { const [r] = await tx.select().from(t.users).innerJoin(t.scimUsers, eq(t.scimUsers.userId, t.users.id)).where(eq(t.users.id, id)); if (r) await this.onPerson(tx, who, { id, email: r.users.email, name: r.users.name, active: !gone && !r.users.disabled, work: r.scim_users.work }); }
  private write<T>(who: DirectoryActor, f: (tx: Tx) => Promise<T>): Promise<T> { return this.db.transaction(async (tx) => { await lockPeople(tx, who.tenantId); return f(tx); }); }
  private at = (d: Date) => d.toISOString();
  private async userViews(db: Db | Tx, rows: { u: UserRow; x: ScimRow | null }[]) {
    const list = rows.length ? await db.select({ user: t.scimMembers.userId, id: t.scimGroups.id, name: t.scimGroups.displayName }).from(t.scimMembers).innerJoin(t.scimGroups, eq(t.scimGroups.id, t.scimMembers.groupId)).where(inArray(t.scimMembers.userId, rows.map((r) => r.u.id))).orderBy(asc(t.scimGroups.displayName)) : [];
    return rows.map(({ u, x }) => {
      const name = defined({ formatted: x?.formattedName ?? undefined, givenName: x?.givenName ?? undefined, familyName: x?.familyName ?? undefined });
      const k = x?.work ?? {}, place = defined({ formatted: k.formatted, streetAddress: k.street, locality: k.city, region: k.region, postalCode: k.postal, country: k.country }), phones = [...(k.phone ? [{ type: 'work', value: k.phone }] : []), ...(k.mobile ? [{ type: 'mobile', value: k.mobile }] : [])];
      return defined({ schemas: k.department ? [S.user, S.work] : [S.user], id: u.id, externalId: x?.externalId ?? undefined, userName: x?.userName ?? u.email, name: Object.keys(name).length ? name : { formatted: u.name }, displayName: x?.displayName ?? u.name, active: !u.disabled, emails: [{ value: u.email, type: 'work', primary: true }], title: k.title, phoneNumbers: phones.length ? phones : undefined, addresses: Object.keys(place).length ? [{ type: 'work', ...place }] : undefined, [S.work]: k.department ? { department: k.department } : undefined, groups: list.filter((g) => g.user === u.id).map((g) => ({ value: g.id, display: g.name, $ref: `${this.base}/Groups/${g.id}` })), meta: { resourceType: 'User', created: this.at(u.createdAt), lastModified: this.at(x?.updatedAt ?? u.createdAt), location: `${this.base}/Users/${u.id}` } });
    });
  }
  async getUser(tenantId: string, id: string, tx: Db | Tx = this.db) { return (await this.userViews(tx, [await load(tx as Tx, tenantId, id)]))[0]!; }
  async listUsers(tenantId: string, q: { filter?: string | undefined; startIndex: number; count: number }) {
    const where: (SQL | undefined)[] = [eq(t.users.tenantId, tenantId), isNull(t.scimUsers.deletedAt)];
    for (const c of parseFilter(q.filter, ['username', 'externalid', 'displayname', 'id', 'emails', 'emails.value', 'active'])) where.push(
      c.attr === 'username' ? sql`lower(coalesce(${t.scimUsers.userName}, ${t.users.email})) = ${c.value.toLowerCase()}` : c.attr === 'externalid' ? eq(t.scimUsers.externalId, c.value) : c.attr === 'displayname' ? sql`lower(coalesce(${t.scimUsers.displayName}, ${t.users.name})) = ${c.value.toLowerCase()}` : c.attr === 'id' ? eq(t.users.id, c.value) : c.attr === 'active' ? eq(t.users.disabled, c.value.toLowerCase() !== 'true') : eq(t.users.email, c.value.toLowerCase()));
    const from = () => this.db.select({ n: sql<number>`count(*)::int` }).from(t.users).leftJoin(t.scimUsers, eq(t.scimUsers.userId, t.users.id)).where(and(...where)), [total] = await from();
    const rows = q.count ? await this.db.select({ u: t.users, x: t.scimUsers }).from(t.users).leftJoin(t.scimUsers, eq(t.scimUsers.userId, t.users.id)).where(and(...where)).orderBy(asc(t.users.createdAt), asc(t.users.id)).limit(q.count).offset(q.startIndex - 1) : [];
    return this.page(total!.n, q.startIndex, await this.userViews(this.db, rows));
  }
  private page = <T,>(totalResults: number, startIndex: number, Resources: T[]) => ({ schemas: [S.list], totalResults, startIndex, itemsPerPage: Resources.length, Resources });

  createUser(who: DirectoryActor, body: unknown) {
    return this.write(who, async (tx) => {
      const w = wantFrom(body), tenantId = who.tenantId; if (!w.userName) throw bad('userName is required.');
      const email = (w.email ?? w.userName).toLowerCase(); if (!isEmail(email)) throw bad('Send a work email address, in emails or as the userName.');
      const row = { userName: w.userName, externalId: w.externalId ?? null, displayName: w.displayName ?? null, givenName: w.givenName ?? null, familyName: w.familyName ?? null, formattedName: w.formattedName ?? null, work: mergeWork({}, w.work) }, name = nameOf(row);
      // Someone deleted earlier and hired again gets the same account back, with their history.
      const [back] = await tx.select({ u: t.users }).from(t.users).innerJoin(t.scimUsers, eq(t.scimUsers.userId, t.users.id)).where(and(eq(t.users.tenantId, tenantId), eq(t.users.email, email), sql`${t.scimUsers.deletedAt} is not null`));
      await assertUserNameFree(tx, tenantId, w.userName, back?.u.id);
      if (back) {
        await tx.update(t.scimUsers).set({ ...row, deletedAt: null, updatedAt: new Date() }).where(eq(t.scimUsers.userId, back.u.id));
        const [u] = await tx.update(t.users).set({ name, ...(back.u.role === 'super_admin' ? {} : { roleSource: 'directory' as const }) }).where(eq(t.users.id, back.u.id)).returning();
        await audit(tx, who, 'user.returned', { type: 'user', id: u!.id }, { name });
        await applyAccess(tx, who, u!, []);
        await setActive(tx, who, u!, w.active ?? true); await this.tell(tx, who, u!.id);
        return this.getUser(tenantId, u!.id, tx);
      }
      await assertEmailFree(tx, tenantId, email);
      const a = accessFor(await ssoConfig(tx, tenantId), []), off = w.active === false;
      const [u] = await tx.insert(t.users).values({ tenantId, email, name, role: a.role, libraryIds: a.libraryIds, roleSource: 'directory', disabled: off, disabledBy: off ? 'directory' : null }).onConflictDoNothing().returning();
      if (!u) throw new ScimFail(409, 'That email address is already in use.', 'uniqueness');
      await tx.insert(t.scimUsers).values({ userId: u.id, tenantId, ...row });
      await audit(tx, who, 'user.created', { type: 'user', id: u.id }, { name, role: u.role, libraries: u.libraryIds, disabled: off });
      await this.tell(tx, who, u.id);
      return this.getUser(tenantId, u.id, tx);
    });
  }
  private update(who: DirectoryActor, id: string, w: Want) { return this.write(who, async (tx) => { const { u, x } = await load(tx, who.tenantId, id); await change(tx, who, u, x, w); await this.tell(tx, who, id); return this.getUser(who.tenantId, id, tx); }); }
  async replaceUser(who: DirectoryActor, id: string, body: unknown) { return this.update(who, id, wantFrom(body)); }
  async patchUser(who: DirectoryActor, id: string, body: unknown) { return this.update(who, id, wantFromPatch(body)); }
  /** Switches the account off and hides it from the directory. The row stays, because campaigns and the audit log refer to it. */
  deleteUser(who: DirectoryActor, id: string) {
    return this.write(who, async (tx) => {
      const { u, x } = await load(tx, who.tenantId, id), off = await setActive(tx, who, u, false);
      await tx.delete(t.scimMembers).where(eq(t.scimMembers.userId, id)); await tx.delete(t.ssoIdentities).where(eq(t.ssoIdentities.userId, id));
      await tx.insert(t.scimUsers).values({ userId: id, tenantId: u.tenantId, userName: x?.userName ?? u.email, deletedAt: new Date() }).onConflictDoUpdate({ target: t.scimUsers.userId, set: { deletedAt: new Date(), updatedAt: new Date() } });
      await audit(tx, who, 'user.removed_by_directory', { type: 'user', id }, { name: off.name });
      await this.tell(tx, who, id, true);
    });
  }

  // ---------- Groups ----------
  private async group(tx: Db | Tx, tenantId: string, id: string): Promise<GroupRow> { const [g] = await tx.select().from(t.scimGroups).where(and(eq(t.scimGroups.id, id), eq(t.scimGroups.tenantId, tenantId))); if (!g) throw missing('Group'); return g; }
  private async groupViews(db: Db | Tx, rows: GroupRow[], members: boolean) {
    const list = members && rows.length ? await db.select({ group: t.scimMembers.groupId, id: t.users.id, name: t.users.name }).from(t.scimMembers).innerJoin(t.users, eq(t.users.id, t.scimMembers.userId)).where(inArray(t.scimMembers.groupId, rows.map((g) => g.id))).orderBy(asc(t.users.createdAt), asc(t.users.id)) : [], by = new Map<string, typeof list>();
    for (const m of list) by.set(m.group, [...(by.get(m.group) ?? []), m]);
    return rows.map((g) => defined({ schemas: [S.group], id: g.id, externalId: g.externalId ?? undefined, displayName: g.displayName, members: members ? (by.get(g.id) ?? []).map((m) => ({ value: m.id, display: m.name, type: 'User', $ref: `${this.base}/Users/${m.id}` })) : undefined, meta: { resourceType: 'Group', created: this.at(g.createdAt), lastModified: this.at(g.updatedAt), location: `${this.base}/Groups/${g.id}` } }));
  }
  async getGroup(tenantId: string, id: string, members = true, tx: Db | Tx = this.db) { return (await this.groupViews(tx, [await this.group(tx, tenantId, id)], members))[0]!; }
  async listGroups(tenantId: string, q: { filter?: string | undefined; startIndex: number; count: number; members: boolean }) {
    const where: SQL[] = [eq(t.scimGroups.tenantId, tenantId)];
    for (const c of parseFilter(q.filter, ['displayname', 'externalid', 'id', 'members', 'members.value'])) where.push(c.attr === 'displayname' ? sql`lower(${t.scimGroups.displayName}) = ${c.value.toLowerCase()}` : c.attr === 'externalid' ? eq(t.scimGroups.externalId, c.value) : c.attr === 'id' ? eq(t.scimGroups.id, c.value) : inArray(t.scimGroups.id, this.db.select({ id: t.scimMembers.groupId }).from(t.scimMembers).where(eq(t.scimMembers.userId, c.value))));
    const [total] = await this.db.select({ n: sql<number>`count(*)::int` }).from(t.scimGroups).where(and(...where)), rows = q.count ? await this.db.select().from(t.scimGroups).where(and(...where)).orderBy(asc(t.scimGroups.createdAt), asc(t.scimGroups.id)).limit(q.count).offset(q.startIndex - 1) : [];
    return this.page(total!.n, q.startIndex, await this.groupViews(this.db, rows, q.members));
  }
  private memberIds(v: unknown): string[] {
    const list = v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
    return [...new Set(list.map((m: unknown) => { const id = typeof m === 'string' ? m : isObj(m) ? field(m, 'value') : undefined; if (typeof id !== 'string' || !id || id.length > 100) throw bad('Each member needs a value with the person’s id.'); return id; }))];
  }
  private async assertPeople(tx: Tx, tenantId: string, ids: string[]) {
    if (!ids.length) return;
    const found = await tx.select({ id: t.users.id }).from(t.users).leftJoin(t.scimUsers, eq(t.scimUsers.userId, t.users.id)).where(and(eq(t.users.tenantId, tenantId), inArray(t.users.id, ids), isNull(t.scimUsers.deletedAt)));
    if (found.length !== ids.length) throw bad('A member does not exist. Groups inside groups are not supported.');
  }
  /** Saves the group, then works out the role of everyone it could affect. */
  private async saveGroup(tx: Tx, who: DirectoryActor, g: GroupRow | null, w: { displayName: string; externalId: string | null; add: string[]; remove: string[] | 'all' }): Promise<string> {
    const [clash] = await tx.select({ id: t.scimGroups.id }).from(t.scimGroups).where(and(eq(t.scimGroups.tenantId, who.tenantId), sql`lower(${t.scimGroups.displayName}) = ${w.displayName.toLowerCase()}`, ...(g ? [ne(t.scimGroups.id, g.id)] : [])));
    if (clash) throw new ScimFail(409, 'A group with that displayName exists.', 'uniqueness');
    await this.assertPeople(tx, who.tenantId, w.add);
    const id = g ? g.id : (await tx.insert(t.scimGroups).values({ tenantId: who.tenantId, displayName: w.displayName, externalId: w.externalId }).returning())[0]!.id, before = (await tx.select({ id: t.scimMembers.userId }).from(t.scimMembers).where(eq(t.scimMembers.groupId, id))).map((m) => m.id);
    const after = new Set(w.remove === 'all' ? [] : before.filter((x) => !w.remove.includes(x))); for (const x of w.add) after.add(x);
    const added = [...after].filter((x) => !before.includes(x)), removed = before.filter((x) => !after.has(x)), renamed = !!g && (g.displayName !== w.displayName || g.externalId !== w.externalId);
    if (g && !renamed && !added.length && !removed.length) return id;
    if (g) await tx.update(t.scimGroups).set({ displayName: w.displayName, externalId: w.externalId, updatedAt: new Date() }).where(eq(t.scimGroups.id, id));
    if (removed.length) await tx.delete(t.scimMembers).where(and(eq(t.scimMembers.groupId, id), inArray(t.scimMembers.userId, removed)));
    if (added.length) {
      await tx.insert(t.scimMembers).values(added.map((userId) => ({ groupId: id, userId })));
      // Being put in a group is how the directory takes on someone who was added by hand.
      const people = await tx.select({ id: t.users.id, email: t.users.email }).from(t.users).where(inArray(t.users.id, added)); await tx.insert(t.scimUsers).values(people.map((p) => ({ userId: p.id, tenantId: who.tenantId, userName: p.email }))).onConflictDoNothing();
    }
    const names = await tx.select({ id: t.users.id, name: t.users.name }).from(t.users).where(inArray(t.users.id, [...added, ...removed, ''])), list = (ids: string[]) => names.filter((n) => ids.includes(n.id)).map((n) => n.name);
    await audit(tx, who, g ? 'group.updated' : 'group.created', { type: 'group', id }, { name: w.displayName, ...(renamed ? { from: { name: g.displayName, externalId: g.externalId }, to: { name: w.displayName, externalId: w.externalId } } : {}), added: list(added), removed: list(removed) });
    await this.recompute(tx, who, g && renamed ? [...new Set([...before, ...after])] : [...added, ...removed]);
    return id;
  }
  private async recompute(tx: Tx, who: DirectoryActor, ids: string[]) { if (ids.length) for (const u of await tx.select().from(t.users).where(inArray(t.users.id, ids))) await syncPerson(tx, who, u); }
  createGroup(who: DirectoryActor, body: unknown) {
    return this.write(who, async (tx) => {
      if (!isObj(body)) throw bad('The body must be a group.', 'invalidSyntax');
      const displayName = text(field(body, 'displayName'), 'displayName'); if (!displayName) throw bad('displayName is required.');
      return this.getGroup(who.tenantId, await this.saveGroup(tx, who, null, { displayName, externalId: text(field(body, 'externalId'), 'externalId') ?? null, add: this.memberIds(field(body, 'members')), remove: [] }), true, tx);
    });
  }
  /** Members are kept when the list is left out, so renaming a group cannot empty it by accident. */
  replaceGroup(who: DirectoryActor, id: string, body: unknown) {
    return this.write(who, async (tx) => {
      const g = await this.group(tx, who.tenantId, id); if (!isObj(body)) throw bad('The body must be a group.', 'invalidSyntax');
      const displayName = text(field(body, 'displayName'), 'displayName'), ext = text(field(body, 'externalId'), 'externalId'), members = field(body, 'members'); if (!displayName) throw bad('displayName is required.');
      await this.saveGroup(tx, who, g, { displayName, externalId: ext === undefined ? g.externalId : ext, add: this.memberIds(members), remove: members === undefined ? [] : 'all' });
      return this.getGroup(who.tenantId, id, true, tx);
    });
  }
  patchGroup(who: DirectoryActor, id: string, body: unknown) {
    return this.write(who, async (tx) => {
      const g = await this.group(tx, who.tenantId, id), before = (await tx.select({ id: t.scimMembers.userId }).from(t.scimMembers).where(eq(t.scimMembers.groupId, id))).map((m) => m.id);
      let displayName = g.displayName, externalId = g.externalId, now = new Set(before);
      for (const o of parsePatch(body)) {
        if (o.path === 'displayname') { const v = o.op === 'remove' ? null : text(o.value, 'displayName'); if (!v) throw bad('displayName is required.'); displayName = v; }
        else if (o.path === 'externalid') externalId = o.op === 'remove' ? null : text(o.value, 'externalId') ?? null;
        else if (o.path === 'members') {
          if (o.filter && (o.op !== 'remove' || o.filter.attr !== 'value')) throw bad('Members can only be chosen by value, to remove them.', 'invalidPath');
          if (o.op === 'remove') { if (o.filter) now.delete(o.filter.value); else if (o.value === undefined || o.value === null) now = new Set(); else for (const x of this.memberIds(o.value)) now.delete(x); }
          else { const add = this.memberIds(o.value); if (o.op === 'replace') now = new Set(); for (const x of add) now.add(x); }
        }
      }
      await this.saveGroup(tx, who, g, { displayName, externalId, add: [...now].filter((x) => !before.includes(x)), remove: before.filter((x) => !now.has(x)) });
    });
  }
  deleteGroup(who: DirectoryActor, id: string) {
    return this.write(who, async (tx) => {
      const g = await this.group(tx, who.tenantId, id), members = await tx.select({ u: t.users }).from(t.scimMembers).innerJoin(t.users, eq(t.users.id, t.scimMembers.userId)).where(eq(t.scimMembers.groupId, id));
      await tx.delete(t.scimGroups).where(eq(t.scimGroups.id, id));
      await audit(tx, who, 'group.deleted', { type: 'group', id }, { name: g.displayName, members: members.map((m) => m.u.name) });
      // Asked directly, because after the last group is gone SCIM would no longer count as the source.
      for (const { u } of members) await applyAccess(tx, who, u, await scimGroupsOf(tx, u.id));
    });
  }
}
