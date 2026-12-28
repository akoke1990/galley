// `pnpm dev`: starts data services, applies migrations, creates the demo tenant once, then runs every app.
// Flags: --prod runs the built web app. --no-web and --no-mcp leave those out.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { ensureEnv } from './env.mjs';
const root = fileURLToPath(new URL('..', import.meta.url)), flags = new Set(process.argv.slice(2));
process.chdir(root); ensureEnv();
const fail = (m) => { console.error(`\n${m}`); process.exit(1); };
const run = (cmd, args) => { const r = spawnSync(cmd, args, { stdio: 'inherit' }); if (r.status !== 0) fail(`"${cmd} ${args.join(' ')}" failed.`); };
const port = (u) => Number(new URL(u).port);
const apps = [
  { name: 'sandbox', port: port(process.env.SANDBOX_URL), args: ['--filter', '@galley/connectors', 'sandbox'], health: `${process.env.SANDBOX_URL}/_state/braze` },
  { name: 'api', port: port(process.env.API_URL), args: ['--filter', '@galley/api', flags.has('--prod') ? 'start' : 'dev'], health: `${process.env.API_URL}/health` },
  ...(flags.has('--no-mcp') ? [] : [{ name: 'mcp', port: port(process.env.MCP_URL), args: ['--filter', '@galley/mcp', flags.has('--prod') ? 'start' : 'dev'], health: `${process.env.MCP_URL}/health` }]),
  ...(flags.has('--no-web') ? [] : [{ name: 'web', port: port(process.env.WEB_URL), args: ['--filter', '@galley/web', flags.has('--prod') ? 'start' : 'dev'], health: `${process.env.WEB_URL}/login` }]),
];
for (const a of apps) await new Promise((ok) => { const s = createServer(); s.once('error', () => fail(`Port ${a.port} is in use, so ${a.name} can't start. Stop the program using it, or change the port in .env.`)); s.listen(a.port, '127.0.0.1', () => s.close(ok)); });
if (!flags.has('--no-docker')) run('docker', ['compose', 'up', '-d', '--wait']);
const { chromium } = createRequire(new URL('../packages/renderer/package.json', import.meta.url))('playwright');
if (!existsSync(chromium.executablePath())) run('pnpm', ['--filter', '@galley/renderer', 'exec', 'playwright', 'install', 'chromium']);
run('pnpm', ['--silent', '--filter', '@galley/api', 'db:migrate']); run('pnpm', ['--silent', '--filter', '@galley/api', 'db:seed']);
const kids = apps.map((a) => {
  const k = spawn('pnpm', ['--silent', ...a.args], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, PORT: String(a.port), API_PORT: String(a.port), MCP_PORT: String(a.port), SANDBOX_PORT: String(a.port) } });
  for (const s of [k.stdout, k.stderr]) { let rest = ''; s.on('data', (d) => { const lines = (rest + d).split('\n'); rest = lines.pop(); for (const l of lines) if (l.trim()) console.log(`${a.name.padEnd(8)}| ${l}`); }); }
  k.on('exit', (c) => { if (!stopping) { console.error(`${a.name} stopped (${c}).`); stop(1); } });
  return k;
});
let stopping = false;
function stop(code = 0) { if (stopping) return; stopping = true; for (const k of kids) try { process.kill(-k.pid, 'SIGTERM'); } catch { /* already gone */ } setTimeout(() => process.exit(code), 2500); }
process.on('SIGINT', () => stop()); process.on('SIGTERM', () => stop());
for (const a of apps) for (let i = 0; ; i++) { if (await fetch(a.health).then((r) => r.ok, () => false)) break; if (i > 240) { console.error(`${a.name} did not start.`); stop(1); } await new Promise((r) => setTimeout(r, 500)); }
console.log(`\nGalley is ready.\n  App       ${process.env.WEB_URL}\n  API docs  ${process.env.API_URL}/docs\n  MCP       ${process.env.MCP_URL}/mcp\n  Sign in   marketer@acme.example / galley-demo (all roles are in README.md)\n`);
