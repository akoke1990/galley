// Starts the whole production stack against a throwaway database, bucket and queue index, probes every address, then runs the live check.
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { ensureEnv } from './env.mjs';
process.chdir(fileURLToPath(new URL('..', import.meta.url))); ensureEnv();
const { Client } = createRequire(new URL('../apps/api/package.json', import.meta.url))('pg'), db = 'galley_verify', main = process.env.DATABASE_URL, at = (u, path) => { const x = new URL(u); x.pathname = path; return String(x); };
const sql = async (...q) => { const c = new Client({ connectionString: main }); await c.connect(); for (const x of q) await c.query(x); await c.end(); };
const env = { ...process.env, DATABASE_URL: at(main, `/${db}`), REDIS_URL: at(process.env.REDIS_URL, '/4'), S3_BUCKET: 'galley-verify', WEB_URL: 'http://localhost:4830', API_URL: 'http://localhost:4831', MCP_URL: 'http://localhost:4832', SANDBOX_URL: 'http://127.0.0.1:4833', LOG_LEVEL: 'warn' };
await sql(`drop database if exists ${db} with (force)`, `create database ${db}`);
const k = spawn(process.execPath, ['scripts/dev.mjs', '--prod', '--no-docker'], { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', code = 1; const gone = new Promise((ok) => k.on('exit', ok)); for (const s of [k.stdout, k.stderr]) s.on('data', (d) => (out += d));
try {
  for (let i = 0; !out.includes('Galley is ready'); i++) { if (i > 300 || k.exitCode !== null) throw new Error(`The stack did not start.\n${out.slice(-2000)}`); await new Promise((r) => setTimeout(r, 200)); }
  console.log(out.split('\n').filter((l) => /Migrations applied|Demo tenant ready/.test(l)).join('\n'));
  let bad = 0; const probe = async (name, url, want, check) => { const r = await fetch(url, { redirect: 'manual', ...(name === 'MCP, no token' ? { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' } : {}) }), text = await r.text(), ok = r.status === want && (!check || check(text, r)); if (!ok) bad++; console.log(`${ok ? 'ok   ' : 'FAIL '} ${name.padEnd(24)} ${r.status}  ${new URL(url).pathname}`); };
  await probe('App', `${env.WEB_URL}/login`, 200, (t) => t.includes('Galley')); await probe('App through its proxy', `${env.WEB_URL}/api/health`, 200); await probe('API health', `${env.API_URL}/health`, 200); await probe('API reference', `${env.API_URL}/docs/`, 200, (t) => /swagger/i.test(t)); await probe('OpenAPI JSON', `${env.API_URL}/docs/json`, 200, (t) => JSON.parse(t).openapi === '3.1.0');
  await probe('OAuth metadata', `${env.API_URL}/.well-known/oauth-authorization-server`, 200); await probe('MCP health', `${env.MCP_URL}/health`, 200); await probe('MCP, no token', `${env.MCP_URL}/mcp`, 401, (_t, r) => /resource_metadata=/.test(r.headers.get('www-authenticate') ?? '')); await probe('MCP resource metadata', `${env.MCP_URL}/.well-known/oauth-protected-resource/mcp`, 200, (t) => JSON.parse(t).resource === `${env.MCP_URL}/mcp`); await probe('Sandbox platforms', `${env.SANDBOX_URL}/_state/braze`, 200);
  const live = await new Promise((ok) => spawn(process.execPath, ['scripts/live-check.mjs'], { env, stdio: 'inherit' }).on('exit', ok)); code = bad || live ? 1 : 0;
} catch (e) { console.error(e.message); } finally { k.kill('SIGTERM'); await gone; await sql(`drop database if exists ${db} with (force)`); }
process.exit(code);
