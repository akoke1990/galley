import { readFileSync } from 'node:fs';
/**
 * The suite's own database, Redis index, bucket and ports, so it never touches a running demo. Two runs with different
 * numbers in GALLEY_E2E_SLOT (0 to 5) share nothing, so they can go on at the same time.
 */
export const SLOT = Number(process.env.GALLEY_E2E_SLOT ?? 0), PORT = { web: 4801 + SLOT, api: 4811 + SLOT, sandbox: 4891 + SLOT }, DB = `galley_e2e${SLOT ? `_${SLOT}` : ''}`;
const base: Record<string, string> = {};
for (const l of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(l); if (m) base[m[1]!] = m[2]!; }
const db = new URL(base.DATABASE_URL!); db.pathname = `/${DB}`;
const redis = new URL(base.REDIS_URL!); redis.pathname = `/${SLOT ? 10 + SLOT : 3}`;
export const WEB = `http://localhost:${PORT.web}`, API = `http://localhost:${PORT.api}`, SANDBOX = `http://127.0.0.1:${PORT.sandbox}`;
export const ENV: Record<string, string> = { ...base, DATABASE_URL: String(db), REDIS_URL: String(redis), S3_BUCKET: DB.replaceAll('_', '-'), WEB_URL: WEB, API_URL: API, API_PORT: String(PORT.api), SANDBOX_URL: SANDBOX, SANDBOX_PORT: String(PORT.sandbox) };
export const ADMIN_DB = base.DATABASE_URL!;
