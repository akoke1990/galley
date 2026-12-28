// `pnpm db:reset`: drops the local demo database and builds it again. Asks first, unless --yes is given.
import { createInterface } from 'node:readline/promises'; import { createRequire } from 'node:module'; import { spawnSync } from 'node:child_process';
import { ensureEnv } from './env.mjs';
ensureEnv(); const url = new URL(process.env.DATABASE_URL), name = url.pathname.slice(1);
if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !/^[a-z0-9_]+$/.test(name)) { console.error('This only resets a local database.'); process.exit(1); }
if (!process.argv.includes('--yes')) { const r = createInterface({ input: process.stdin, output: process.stdout }), a = await r.question(`Delete every campaign, person and audit entry in "${name}" and start again? Type yes: `); r.close(); if (a.trim() !== 'yes') process.exit(1); }
const { Client } = createRequire(new URL('../apps/api/package.json', import.meta.url))('pg'), admin = new URL(url); admin.pathname = '/postgres';
const c = new Client({ connectionString: String(admin) }); await c.connect(); await c.query(`drop database if exists ${name} with (force)`); await c.query(`create database ${name}`); await c.end();
for (const s of ['db:migrate', 'db:seed']) { const r = spawnSync('pnpm', ['--silent', '--filter', '@galley/api', s], { stdio: 'inherit' }); if (r.status) process.exit(r.status); }
console.log('Done. Restart the app if it is running.');
