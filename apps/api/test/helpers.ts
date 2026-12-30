import { randomBytes } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import pg from 'pg';
import { startSandbox } from '@galley/connectors';
import { closeRenderer } from '@galley/renderer';
import type { Env } from '../src/env.js';
import type { Deps } from '../src/deps.js';
import { connect } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { seed, type Seeded } from '../src/db/seed.js';
import { PASSWORD, USERS } from '../src/db/demo.js';
import { COOKIE } from '../src/auth.js';
import { buildServer, type App, type Services } from '../src/server.js';
import type { Storage } from '../src/storage.js';

const { ensureEnv } = (await import('../../../scripts/env.mjs' as string)) as { ensureEnv(): void };
export function memoryStorage(): Storage { const m = new Map<string, { body: Buffer; mime: string }>(); return { async init() {}, async put(k, b, mime) { m.set(k, { body: Buffer.from(b), mime }); }, async get(k) { const x = m.get(k); if (!x) throw new Error(`missing ${k}`); return x; } }; }

export const freePort = () => new Promise<number>((ok, no) => { const s = createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); }); });
export type Call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any; raw: Buffer; headers: Record<string, unknown> }>;
export interface World { app: App; s: Services; d: Deps; pool: pg.Pool; seeded: Seeded; sandbox: string; as(user: string): Promise<Call>; anon: Call; token(token: string): Call; close(): Promise<void> }
/** pool.end() returns before Postgres has let go. Dropping too early kills those connections and fails the run. */
export async function dropDatabase(admin: pg.Client, name: string): Promise<void> {
  for (let i = 0; i < 100 && (await admin.query('select 1 from pg_stat_activity where datname = $1', [name])).rowCount; i++) await new Promise((r) => setTimeout(r, 20));
  await admin.query(`drop database if exists ${name} with (force)`);
}
/** A private database, sandbox and server per suite, so suites can run at the same time. */
export async function world(opt: { campaigns?: boolean; mcpUrl?: string; relayApiToken?: string; /** Also serve on a real port, for clients outside this process. */ listen?: boolean } = {}): Promise<World> {
  ensureEnv();
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL }), name = `galley_test_${randomBytes(5).toString('hex')}`;
  await admin.connect(); await admin.query(`create database ${name}`);
  const url = process.env.DATABASE_URL!.replace(/\/[^/]*$/, `/${name}`), box = await startSandbox({ port: 0 });
  const undo = async () => { await dropDatabase(admin, name); await admin.end(); };
  try { await runMigrations(url); } catch (e) { await box.close(); await undo(); throw e; }
  const { db, pool } = connect(url, 4), env: Env = { DATABASE_URL: url, REDIS_URL: '', S3_ENDPOINT: '', S3_BUCKET: '', S3_ACCESS_KEY: '', S3_SECRET_KEY: '', SECRET_KEY: randomBytes(32).toString('hex'), WEB_URL: 'http://localhost:4700', API_URL: `http://localhost:${opt.listen ? await freePort() : 4710}`, MCP_URL: opt.mcpUrl ?? 'http://localhost:4720', SANDBOX_URL: box.url, API_PORT: 0, API_HOST: '127.0.0.1', ...(opt.relayApiToken ? { RELAY_API_TOKEN: opt.relayApiToken } : {}), NODE_ENV: 'test', JOB_PREFIX: 't', LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent' };
  const jobs: Promise<unknown>[] = [], d: Deps = { db, env, storage: memoryStorage(), queue: { add: async (n: string, data: { id: string }) => { jobs.push((n === 'signatures' ? s.rollouts : s.renders).process(data.id).catch(() => undefined)); return undefined as never; } } as Deps['queue'] };
  const { app, s } = await buildServer(d);
  let seeded: Seeded;
  try { seeded = (await seed(d, { campaigns: opt.campaigns ?? false }))!; await app.ready(); if (opt.listen) await app.listen({ port: Number(new URL(env.API_URL).port), host: '127.0.0.1' }); } catch (e) { await app.close(); await box.close(); await pool.end(); await undo(); throw e; }
  const caller = (auth: Record<string, string>): Call => async (method, path, body, headers = {}) => {
    const r = await app.inject({ method, url: path, headers: { ...auth, ...(body !== undefined && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { payload: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {}) });
    let json: unknown = null; try { json = JSON.parse(r.body); } catch { /* not JSON */ }
    return { status: r.statusCode, body: json, raw: r.rawPayload, headers: r.headers };
  };
  const anon = caller({});
  return {
    app, s, d, pool, seeded, sandbox: box.url, anon, token: (x) => caller({ authorization: `Bearer ${x}` }),
    async as(user) { const r = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: USERS.find((u) => u.key === user)!.email, password: PASSWORD }, remoteAddress: `10.0.0.${1 + USERS.findIndex((u) => u.key === user)}` }); const c = r.cookies.find((x) => x.name === COOKIE); if (!c) throw new Error(`Sign-in failed for ${user}: ${r.body}`); return caller({ cookie: `${COOKIE}=${c.value}`, origin: 'http://localhost:4700' }); },
    async close() { await Promise.all(jobs); await app.close(); await box.close(); await closeRenderer(); await pool.end(); await undo(); },
  };
}

const el = (id: number, type: string, name: string, more: object) => ({ id, type, name, visible: true, style: {}, guardrails: {}, ...more });
/** A small module for testing what happens when a new version of one is published. */
export const probe = {
  text: (id: number, name: string, copy: string, guardrails: object = {}) => el(id, 'text', name, { content: [{ type: 'paragraph', runs: [{ text: copy }] }], guardrails }),
  button: (id: number, name: string, label: string, url: string, guardrails: object = {}) => el(id, 'button', name, { label, url, guardrails }),
  def: (key: string, elements: object[], more: object = {}) => ({ key, name: 'Probe', category: 'Content', rationale: 'For tests', role: 'content', channels: ['email'], version: 1, style: { background: '#FFFFFF' }, backgrounds: ['#FFFFFF', '#F3F5FA'], variations: ['sky'], rows: [{ columns: [{ width: 100, elements }] }], ...more }),
  publish: async (brand: Call, w: World, d: object) => {
    const saved = await brand('POST', '/v1/modules', d), { key } = d as { key: string }; if (saved.status !== 200) throw new Error(JSON.stringify(saved.body));
    const live = await brand('POST', `/v1/modules/${key}/publish`, { update_policy: 'optional', library_ids: [w.seeded.libraries.wealth_management!] }); if (live.status !== 200) throw new Error(JSON.stringify(live.body));
  },
};
