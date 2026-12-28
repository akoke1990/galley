// Recreates the suite's database, then migrates and seeds it with the app's own scripts.
import { createRequire } from 'node:module'; import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { ADMIN_DB, ENV } from './env.js';
const api = fileURLToPath(new URL('../apps/api/', import.meta.url)), pg = createRequire(api)('pg') as { Client: new (c: { connectionString: string }) => { connect(): Promise<void>; query(q: string): Promise<unknown>; end(): Promise<void> } };
const c = new pg.Client({ connectionString: ADMIN_DB }); await c.connect();
await c.query('drop database if exists galley_e2e with (force)'); await c.query('create database galley_e2e'); await c.end();
for (const f of ['migrate', 'seed']) { const r = spawnSync('npx', ['tsx', `src/db/${f}.ts`], { cwd: api, env: { ...process.env, ...ENV }, stdio: 'inherit' }); if (r.status) process.exit(r.status); }
