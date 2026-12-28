import { and, asc, eq, isNull, lt, notInArray } from 'drizzle-orm';
import { MAX_BRIEF_CHARS } from '@galley/ai';
import { Outbound, OutboundError, SANDBOX_MCP, mcp } from '@galley/connectors';
import { GalleyError, authorize, type Actor } from '@galley/governance';
import { decrypt, encrypt, hashToken, newToken } from '../crypto.js';
import type { Deps } from '../deps.js';
import type { Env } from '../env.js';
import { t, type Db, type Tx } from '../db/index.js';
import { assertPublicUrl } from './assets.js';
import { audit } from './audit.js';
import type { ConnectionRow } from './release.js';

/** Kept encrypted in the connection's credentials. `service` is where tokens may be sent. It is set at sign-in and never rediscovered. */
interface Secrets { how: 'oauth' | 'token'; token?: string; manual?: mcp.McpClient; client?: mcp.McpClient; service?: mcp.SignInService; grant?: mcp.Grant }
interface Pending { verifier: string; service: mcp.SignInService; client: mcp.McpClient }
type ToolRow = typeof t.mcpTools.$inferSelect;
export type ToolAction = 'on' | 'off';
export const MCP = 'mcp', MCP_COOKIE = 'galley_mcp', MCP_MINUTES = 10, CALL_MS = 30_000;
/** Shown on the Connections page as `?signin=<code>`. The service's own wording never reaches the page. */
export type SignInResult = 'done' | 'cancelled' | 'expired' | 'failed';
export const mcpRedirect = (env: Env) => `${new URL(env.WEB_URL).origin}/api/v1/mcp/callback`;

const onThisComputer = (url: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
/** The bundled sandbox gives anyone access, so it counts only while the web app itself is on this computer. */
export const sandboxMcp = (env: Env) => (onThisComputer(env.WEB_URL) && onThisComputer(env.SANDBOX_URL) ? { id: 'sandbox', label: SANDBOX_MCP.label, url: `${new URL(env.SANDBOX_URL).origin}${SANDBOX_MCP.path}` } : null);
const refused = (m: string) => new GalleyError('UPSTREAM', m, { provider: MCP });
const signedOut = () => new GalleyError('INVALID_STATE', 'This tool server is not signed in. A super admin can sign in again under Connections.', { reason: 'signed_out' });

/** Connections that can fetch a brief right now: signed in, with a job whose tool is on and still fits. */
export async function briefReady(db: Db | Tx, tenantId: string): Promise<Set<string>> {
  const rows = await db.select({ id: t.connections.id, def: t.mcpTools.def, mapping: t.mcpJobs.mapping }).from(t.connections).innerJoin(t.mcpJobs, eq(t.mcpJobs.connectionId, t.connections.id)).innerJoin(t.mcpTools, and(eq(t.mcpTools.connectionId, t.connections.id), eq(t.mcpTools.name, t.mcpJobs.tool))).where(and(eq(t.connections.tenantId, tenantId), eq(t.connections.provider, MCP), isNull(t.connections.disconnectedAt), eq(t.mcpTools.state, 'on')));
  return new Set(rows.filter((r) => !mcp.mappingProblem(r.def, r.mapping)).map((r) => r.id));
}

export class McpService {
  /** One refresh at a time per connection in this process. The row lock does the same between processes. */
  private refreshing = new Map<string, Promise<string>>();
  constructor(private d: Deps) {}
  private read = (c: Pick<ConnectionRow, 'credentials'>) => JSON.parse(decrypt(c.credentials, this.d.env.SECRET_KEY)) as Secrets;
  private seal = (x: Secrets) => encrypt(JSON.stringify(x), this.d.env.SECRET_KEY);
  /** Only a sandbox connection may reach this computer, and it may reach nothing else. */
  private out(c: Pick<ConnectionRow, 'sandbox' | 'settings'>, timeoutMs = CALL_MS, maxBytes = 2 * 1024 * 1024) { return new Outbound({ ...(c.sandbox ? { local: new URL(this.d.env.SANDBOX_URL).origin } : {}), timeoutMs: Number(c.settings.timeoutMs) || timeoutMs, maxBytes }); }
  async load(db: Db | Tx, tenantId: string, id: string, lock = false): Promise<ConnectionRow> {
    const q = db.select().from(t.connections).where(and(eq(t.connections.id, id), eq(t.connections.tenantId, tenantId), eq(t.connections.provider, MCP), isNull(t.connections.disconnectedAt))), [c] = await (lock ? q.for('update') : q);
    if (!c || (c.sandbox && !sandboxMcp(this.d.env))) throw new GalleyError('NOT_FOUND', 'Tool server not found.');
    return c;
  }

  // ---------- Adding and signing in ----------
  async add(a: Actor, x: { name: string; url: string; libraryIds: string[]; how: 'oauth' | 'token'; token?: string | undefined; client?: mcp.McpClient | undefined }): Promise<ConnectionRow> {
    authorize(a, 'settings.manage');
    const u = new URL(x.url), box = sandboxMcp(this.d.env), sandbox = u.href === box?.url;
    // The address is shown to everyone who can use the connection, so nothing secret may be part of it.
    if (u.username || u.password || u.search || u.hash) throw new GalleyError('VALIDATION', 'Enter the address only, without anything after a “?” or “#”.');
    if (!sandbox) await assertPublicUrl(u.href);
    if (x.how === 'token' && !x.token) throw new GalleyError('VALIDATION', 'Enter the access token.');
    const secrets: Secrets = x.how === 'token' ? { how: 'token', token: x.token! } : { how: 'oauth', ...(x.client ? { manual: x.client } : {}) };
    return this.d.db.transaction(async (tx) => { const [c] = await tx.insert(t.connections).values({ tenantId: a.tenantId, provider: MCP, name: x.name, baseUrl: u.href, credentials: this.seal(secrets), sandbox, libraryIds: x.libraryIds }).returning(); await audit(tx, a, 'connection.created', { type: 'connection', id: c!.id }, { provider: MCP, name: x.name, host: u.host, signIn: x.how }); return c!; });
  }
  async setClient(a: Actor, id: string, client: mcp.McpClient): Promise<void> {
    authorize(a, 'settings.manage');
    await this.d.db.transaction(async (tx) => { const c = await this.load(tx, a.tenantId, id, true), x = this.read(c); if (x.how !== 'oauth') throw new GalleyError('VALIDATION', 'This server uses an access token, not a client ID.'); const { grant: _g, client: _c, service: _s, ...rest } = x; await tx.update(t.connections).set({ credentials: this.seal({ ...rest, manual: client }) }).where(eq(t.connections.id, id)); await tx.delete(t.mcpSignIns).where(eq(t.mcpSignIns.connectionId, id)); await audit(tx, a, 'mcp.client_set', { type: 'connection', id }, { server: c.name }); });
  }
  async setToken(a: Actor, id: string, token: string): Promise<void> {
    authorize(a, 'settings.manage');
    await this.d.db.transaction(async (tx) => { const c = await this.load(tx, a.tenantId, id, true); if (this.read(c).how !== 'token') throw new GalleyError('VALIDATION', 'This server uses sign-in, not an access token.'); await tx.update(t.connections).set({ credentials: this.seal({ how: 'token', token }) }).where(eq(t.connections.id, id)); await audit(tx, a, 'mcp.token_set', { type: 'connection', id }, { server: c.name }); });
  }
  /** Returns the address of the service's own sign-in page, and a value for a cookie that ties the answer to this browser. */
  async start(a: Actor, id: string): Promise<{ url: string; browser: string }> {
    authorize(a, 'settings.manage');
    const { db, env } = this.d, c = await this.load(db, a.tenantId, id), x = this.read(c), redirect = mcpRedirect(env);
    if (x.how !== 'oauth') throw new GalleyError('VALIDATION', 'This server uses an access token, so there is nothing to sign in to.');
    const out = this.out(c, 20_000);
    const go = await out.run(async () => {
      const service = await mcp.findSignIn(c.baseUrl, out);
      // The secret an admin pasted belongs to the service it was first used with.
      if (x.manual && x.service && x.service.issuer !== service.issuer) throw new GalleyError('INVALID_STATE', 'This server now uses a different sign-in service. Disconnect it and add it again if you trust the change.');
      const fresh = x.client && x.service?.issuer === service.issuer && !(x.client.client_secret_expires_at && x.client.client_secret_expires_at * 1000 < Date.now()) ? x.client : undefined, client = x.manual ?? fresh ?? (await mcp.register(service, redirect, env.WEB_URL, out));
      const state = newToken('mst'), begun = await mcp.begin(service, client, redirect, state);
      return { state, url: out.check(begun.url).href, pending: { verifier: begun.verifier, service, client } satisfies Pending };
    }).catch((e: unknown) => { throw this.explain(e); });
    const browser = newToken('msb');
    await db.transaction(async (tx) => {
      await this.load(tx, a.tenantId, id, true);
      await tx.delete(t.mcpSignIns).where(lt(t.mcpSignIns.expiresAt, new Date()));
      await tx.insert(t.mcpSignIns).values({ stateHash: hashToken(go.state), browserHash: hashToken(browser), connectionId: id, userId: a.userId, secret: encrypt(JSON.stringify(go.pending), env.SECRET_KEY), expiresAt: new Date(Date.now() + MCP_MINUTES * 60_000) });
    });
    return { url: go.url, browser };
  }
  /** Finishes a sign-in. Deleting the row is what makes the state single use. */
  async finish(a: Actor, q: { state?: string | undefined; code?: string | undefined; iss?: string | undefined; error?: string | undefined }, browser: string | undefined): Promise<{ id?: string; result: SignInResult; why?: string }> {
    authorize(a, 'settings.manage');
    const { db, env } = this.d; if (!q.state) return { result: 'expired' };
    const [s] = await db.delete(t.mcpSignIns).where(eq(t.mcpSignIns.stateHash, hashToken(q.state))).returning();
    if (!s || !browser || hashToken(browser) !== s.browserHash || s.userId !== a.userId || s.expiresAt <= new Date()) return { result: 'expired' };
    const id = s.connectionId, c = await this.load(db, a.tenantId, id).catch(() => null); if (!c) return { result: 'expired' };
    const p = JSON.parse(decrypt(s.secret, env.SECRET_KEY)) as Pending;
    // The issuer is checked for refusals too, so another service cannot end this sign-in.
    if (q.iss !== undefined && q.iss !== p.service.issuer) return { id, result: 'failed', why: 'issuer' };
    if (q.error || !q.code) return { id, result: q.error === 'access_denied' ? 'cancelled' : 'failed' };
    const out = this.out(c, 20_000); let grant: mcp.Grant;
    try { grant = await out.run(() => mcp.exchange(p.service, p.client, { code: q.code!, iss: q.iss, verifier: p.verifier, redirect: mcpRedirect(env) }, out)); } catch (e) { return { id, result: 'failed', why: (e as Error).name }; }
    const kept = await db.transaction(async (tx) => {
      const now = await this.load(tx, a.tenantId, id, true).catch(() => null); if (!now) return false;
      const x = this.read(now); if (x.manual && x.manual.client_id !== p.client.client_id) return false;
      await tx.update(t.connections).set({ credentials: this.seal({ ...x, ...(x.manual ? {} : { client: p.client }), service: p.service, grant }) }).where(eq(t.connections.id, id));
      await audit(tx, a, 'mcp.signed_in', { type: 'connection', id }, { server: now.name, issuer: p.service.issuer, access: grant.scope ?? p.service.scope ?? null }); return true;
    });
    return { id, result: kept ? 'done' : 'expired' };
  }
  /** The token for a call. `spent` is one the server just refused. */
  private async token(c: ConnectionRow, a: Actor, spent?: string): Promise<string> {
    const [now] = await this.d.db.select().from(t.connections).where(and(eq(t.connections.id, c.id), isNull(t.connections.disconnectedAt))); if (!now) throw signedOut();
    const x = this.read(now); if (x.how === 'token') { if (spent) throw refused('The server did not accept the access token.'); return x.token!; }
    if (!x.grant) throw signedOut();
    if (x.grant.access !== spent && (x.grant.expires === undefined || x.grant.expires - 60_000 > Date.now())) return x.grant.access;
    let p = this.refreshing.get(c.id); if (!p) { p = this.renew(c, a, spent).finally(() => this.refreshing.delete(c.id)); this.refreshing.set(c.id, p); }
    return p;
  }
  /** Refresh tokens usually work once, so the row stays locked from reading the old one to storing the new one. */
  private async renew(c: ConnectionRow, a: Actor, spent?: string): Promise<string> {
    const r = await this.d.db.transaction(async (tx) => {
      const now = await this.load(tx, c.tenantId, c.id, true), x = this.read(now), g = x.grant; if (!g || !x.service) return null;
      if (g.access !== spent && (g.expires === undefined || g.expires - 60_000 > Date.now())) return g.access;
      const client = x.manual ?? x.client, out = this.out(c, 10_000); let next: mcp.Grant | null = null;
      if (g.refresh && client) try { next = await out.run(() => mcp.refresh(x.service!, client, g.refresh!, out)); } catch (e) {
        // Only a clear "no" ends the sign-in. A service that is down keeps it.
        if (e instanceof OutboundError || !/invalid_grant|invalid_client|unauthorized_client/.test(String((e as { code?: string }).code))) return { failed: true as const };
      }
      const { grant: _old, ...rest } = x; await tx.update(t.connections).set({ credentials: this.seal({ ...rest, ...(next ? { grant: { ...next, refresh: next.refresh ?? g.refresh! } } : {}) }) }).where(eq(t.connections.id, c.id));
      if (!next) await audit(tx, a, 'mcp.signed_out', { type: 'connection', id: c.id }, { server: c.name, why: 'The sign-in ended at the service.' });
      return next?.access ?? null;
    });
    if (r && typeof r === 'object') throw refused('The sign-in service is not answering. Try again in a few minutes.');
    if (!r) throw signedOut(); return r;
  }
  private session(c: ConnectionRow, a: Actor): mcp.Session { let used: string | undefined; const out = this.out(c); return { url: c.baseUrl, out, auth: { token: async () => (used = await this.token(c, a)), onUnauthorized: async () => { await this.token(c, a, used); } } }; }
  /** What went wrong, in Galley's words. Text from the server is never passed on as if Galley said it. */
  private explain(e: unknown): Error {
    if (e instanceof GalleyError) return e; if (e instanceof OutboundError) return new GalleyError('UPSTREAM', `The tool server could not be used. ${e.message}`, { provider: MCP, vendorCode: e.code });
    if (e instanceof mcp.SignInError) return new GalleyError(e.code === 'client_needed' ? 'INVALID_STATE' : 'UPSTREAM', e.message, { reason: e.code });
    const status = (e as { data?: { status?: number } }).data?.status, name = (e as Error).name;
    if (name === 'UnauthorizedError' || status === 401) return refused('The tool server refused the sign-in. A super admin can sign in again under Connections.');
    if (name === 'InsufficientScopeError' || status === 403) return refused('This sign-in does not allow that. A super admin can sign in again with an account that has access.');
    if (status === 404) return refused('There is no tool server at this address any more.');
    return refused('The tool server gave an answer Galley could not use.');
  }

  // ---------- Tools ----------
  async tools(id: string): Promise<ToolRow[]> { return this.d.db.select().from(t.mcpTools).where(eq(t.mcpTools.connectionId, id)).orderBy(asc(t.mcpTools.name)); }
  /** Records what the server offers now. A tool that differs from what was allowed is turned off until someone reads it again. */
  private async record(a: Actor, c: ConnectionRow, defs: mcp.ToolDef[]): Promise<void> {
    await this.d.db.transaction(async (tx) => {
      await this.load(tx, c.tenantId, c.id, true);
      const have = new Map((await tx.select().from(t.mcpTools).where(eq(t.mcpTools.connectionId, c.id))).map((r) => [r.name, r]));
      for (const def of defs) {
        const print = mcp.fingerprint(def), was = have.get(def.name), changed = !!was?.approvedFingerprint && was.approvedFingerprint !== print, state = !was ? 'off' : changed ? 'changed' : was.state === 'gone' ? 'off' : was.state === 'changed' ? 'off' : was.state;
        const row = { def, fingerprint: print, state, seenAt: new Date() } as const;
        await tx.insert(t.mcpTools).values({ connectionId: c.id, name: def.name, ...row }).onConflictDoUpdate({ target: [t.mcpTools.connectionId, t.mcpTools.name], set: row });
        if (changed && was.state === 'on') await audit(tx, a, 'mcp.tool_changed', { type: 'connection', id: c.id }, { server: c.name, tool: def.name, from: was.approvedFingerprint, to: print, result: 'turned off' });
      }
      const names = defs.map((x) => x.name), gone = await tx.update(t.mcpTools).set({ state: 'gone' }).where(and(eq(t.mcpTools.connectionId, c.id), ...(names.length ? [notInArray(t.mcpTools.name, names)] : []))).returning();
      for (const g of gone) if (have.get(g.name)?.state === 'on') await audit(tx, a, 'mcp.tool_changed', { type: 'connection', id: c.id }, { server: c.name, tool: g.name, result: 'no longer offered' });
    });
  }
  async refreshTools(a: Actor, id: string): Promise<{ skipped: number }> {
    authorize(a, 'settings.manage'); const c = await this.load(this.d.db, a.tenantId, id);
    let r: Awaited<ReturnType<typeof mcp.listTools>>; try { r = await mcp.listTools(this.session(c, a)); } catch (e) { throw this.explain(e); }
    await this.record(a, c, r.tools); return { skipped: r.skipped };
  }
  /** The admin sends the fingerprint they were shown, so a change in the meantime is not approved unseen. */
  async setTool(a: Actor, id: string, x: { name: string; to: ToolAction; fingerprint: string }): Promise<void> {
    authorize(a, 'settings.manage');
    await this.d.db.transaction(async (tx) => {
      const c = await this.load(tx, a.tenantId, id, true), at = and(eq(t.mcpTools.connectionId, id), eq(t.mcpTools.name, x.name)), [r] = await tx.select().from(t.mcpTools).where(at);
      if (!r || (x.to === 'on' && r.state === 'gone')) throw new GalleyError('NOT_FOUND', 'The server no longer offers this tool.');
      if (x.to === 'on' && r.fingerprint !== x.fingerprint) throw new GalleyError('VERSION_CONFLICT', 'This tool changed while you were reading it. Read it again first.');
      await tx.update(t.mcpTools).set(x.to === 'on' ? { state: 'on', approved: r.def, approvedFingerprint: r.fingerprint, approvedBy: a.userId } : { state: r.state === 'gone' ? 'gone' : 'off', approved: null, approvedFingerprint: null, approvedBy: null }).where(at);
      await audit(tx, a, x.to === 'on' ? 'mcp.tool_allowed' : 'mcp.tool_turned_off', { type: 'connection', id }, { server: c.name, tool: x.name, fingerprint: r.fingerprint });
    });
  }
  /** The only place a tool is called. It must be on, unchanged, and every attempt is recorded whatever happens. */
  private async call(a: Actor, c: ConnectionRow, name: string, job: string, argsFor: (d: mcp.ToolDef) => Record<string, unknown>) {
    const [r] = await this.d.db.select().from(t.mcpTools).where(and(eq(t.mcpTools.connectionId, c.id), eq(t.mcpTools.name, name)));
    if (!r?.approvedFingerprint || r.state !== 'on' || r.fingerprint !== r.approvedFingerprint) throw new GalleyError('INVALID_STATE', r?.state === 'changed' ? 'This tool changed since it was allowed, so it is off. A super admin can review it under Connections.' : 'This tool is off. A super admin can allow it under Connections.', { reason: r?.state ?? 'gone' });
    const args = argsFor(r.def), began = Date.now(), note = (status: string, bytes = 0) => this.d.db.transaction((tx) => audit(tx, a, 'mcp.called', { type: 'connection', id: c.id }, { server: c.name, tool: name, job, status, bytes, ms: Date.now() - began }));
    let o: mcp.CallOutcome; const s = this.session(c, a);
    try { o = await mcp.callTool(s, name, r.approvedFingerprint, args); } catch (e) { await note(e instanceof OutboundError ? e.code.toLowerCase() : 'failed', s.out.bytes); throw this.explain(e); }
    if ('changed' in o) { await this.record(a, c, o.changed); await note('refused'); throw new GalleyError('INVALID_STATE', o.offered ? 'This tool changed since it was allowed, so it was not used and is now off. A super admin can review it under Connections.' : 'The server no longer offers this tool.', { reason: o.offered ? 'changed' : 'gone' }); }
    await note(o.result.isError ? 'tool_error' : 'ok', o.bytes);
    if (o.result.isError) throw refused(`${c.name} answered: “${mcp.cleanText(mcp.resultText(o.result)).replace(/\s+/g, ' ').slice(0, 200) || 'no details'}”`);
    return o.result;
  }

  // ---------- The "Get brief" job ----------
  private brief = (a: Actor, c: ConnectionRow, tool: string, m: mcp.BriefMapping, task: string, job: string) => this.call(a, c, tool, job, (d) => {
    const bad = mcp.mappingProblem(d, m); if (bad) throw new GalleyError('INVALID_STATE', `“Get brief” needs to be set up again. ${bad}`);
    const args = mcp.briefArguments(d, m, task); if (!args) throw new GalleyError('VALIDATION', 'This tool expects a number as the task ID.'); return args;
  });
  async saveJob(a: Actor, id: string, tool: string, m: mcp.BriefMapping): Promise<void> {
    authorize(a, 'settings.manage');
    await this.d.db.transaction(async (tx) => {
      const c = await this.load(tx, a.tenantId, id, true), [r] = await tx.select().from(t.mcpTools).where(and(eq(t.mcpTools.connectionId, id), eq(t.mcpTools.name, tool)));
      if (r?.state !== 'on') throw new GalleyError('VALIDATION', 'Allow this tool first.'); const bad = mcp.mappingProblem(r.def, m); if (bad) throw new GalleyError('VALIDATION', bad);
      const row = { tool, mapping: m, updatedAt: new Date() }; await tx.insert(t.mcpJobs).values({ connectionId: id, job: 'brief', ...row }).onConflictDoUpdate({ target: [t.mcpJobs.connectionId, t.mcpJobs.job], set: row });
      await audit(tx, a, 'mcp.job_set', { type: 'connection', id }, { server: c.name, job: 'brief', tool, argument: m.id, fixed: Object.keys(m.fixed) });
    });
  }
  async clearJob(a: Actor, id: string): Promise<void> { authorize(a, 'settings.manage'); await this.d.db.transaction(async (tx) => { const c = await this.load(tx, a.tenantId, id, true); await tx.delete(t.mcpJobs).where(eq(t.mcpJobs.connectionId, id)); await audit(tx, a, 'mcp.job_removed', { type: 'connection', id }, { server: c.name, job: 'brief' }); }); }
  async job(id: string) { const [j] = await this.d.db.select().from(t.mcpJobs).where(and(eq(t.mcpJobs.connectionId, id), eq(t.mcpJobs.job, 'brief'))); return j ? { tool: j.tool, ...j.mapping } : null; }
  /** Runs an unsaved setup with a real task ID and lists where the result holds text, so an admin can point at the right place. */
  async tryJob(a: Actor, id: string, tool: string, m: mcp.BriefMapping, task: string) { authorize(a, 'settings.manage'); const c = await this.load(this.d.db, a.tenantId, id), r = await this.brief(a, c, tool, m, task, 'try'); return { ...mcp.readBriefResult(r, m), text: mcp.readBriefResult(r, m).text.slice(0, 2000), places: mcp.places(mcp.resultData(r)) }; }
  /** The caller has already checked that this person may use the connection. */
  async getBrief(a: Actor, c: ConnectionRow, task: string): Promise<{ id: string; title: string; text: string; url?: string }> {
    const j = await this.job(c.id); if (!j) throw new GalleyError('INVALID_STATE', `${c.name} is not set up to get briefs.`);
    const { tool, ...m } = j, r = mcp.readBriefResult(await this.brief(a, await this.load(this.d.db, a.tenantId, c.id), tool, m, task, 'brief'), m);
    if (!r.text) throw refused('The answer has no brief where one was expected. A super admin can check the setup under Connections.');
    if (r.text.length > MAX_BRIEF_CHARS) throw refused(`The brief is ${r.text.length.toLocaleString('en-US')} characters. The limit is ${MAX_BRIEF_CHARS.toLocaleString('en-US')}.`);
    return { id: task, ...r };
  }

  // ---------- Leaving ----------
  /** Call inside the transaction that disconnects. The connection row itself stays, with its credentials erased. */
  async forget(tx: Tx, id: string): Promise<void> { for (const x of [t.mcpSignIns, t.mcpJobs, t.mcpTools] as const) await tx.delete(x).where(eq(x.connectionId, id)); }
  /** Tells the service the tokens are finished. Best effort, after the local copies are gone. */
  async revoke(c: ConnectionRow): Promise<void> { try { const x = this.read(c), client = x.manual ?? x.client, out = this.out(c, 5000); if (x.grant && x.service && client) await out.run(() => mcp.revoke(x.service!, client, x.grant!, out)); } catch { /* the local copies are already erased */ } }
  /** For the admin list. Says whether it is signed in, never with what. */
  describe(c: ConnectionRow) { const x = this.read(c); return { sign_in: x.how, signed_in: x.how === 'token' || !!x.grant, client_id: x.manual?.client_id ?? null, issuer: x.service?.issuer ?? null, access: x.grant?.scope ?? null }; }
}
