import { readFileSync } from 'node:fs';
/** The suite's own database, Redis index, bucket and ports, so it never touches a running demo. */
export const PORT = { web: 4801, api: 4811, sandbox: 4891 };
const base: Record<string, string> = {};
for (const l of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(l); if (m) base[m[1]!] = m[2]!; }
const db = new URL(base.DATABASE_URL!); db.pathname = '/galley_e2e';
const redis = new URL(base.REDIS_URL!); redis.pathname = '/3';
export const WEB = `http://localhost:${PORT.web}`, API = `http://localhost:${PORT.api}`, SANDBOX = `http://127.0.0.1:${PORT.sandbox}`;
export const ENV: Record<string, string> = { ...base, DATABASE_URL: String(db), REDIS_URL: String(redis), S3_BUCKET: 'galley-e2e', WEB_URL: WEB, API_URL: API, API_PORT: String(PORT.api), SANDBOX_URL: SANDBOX, SANDBOX_PORT: String(PORT.sandbox) };
export const ADMIN_DB = base.DATABASE_URL!;
