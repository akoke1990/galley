// Creates .env on first run with random secrets. Never overwrites an existing file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const path = fileURLToPath(new URL('../.env', import.meta.url));
const r = (n = 24) => randomBytes(n).toString('hex');
export function ensureEnv() {
  if (!existsSync(path)) {
    const pg = r(), s3 = r();
    writeFileSync(path, `# Local development settings. Created by scripts/env.mjs. Do not commit.
POSTGRES_PASSWORD=${pg}
POSTGRES_PORT=4732
REDIS_PORT=4779
S3_PORT=4770
S3_ACCESS_KEY=galley
S3_SECRET_KEY=${s3}
DATABASE_URL=postgres://galley:${pg}@127.0.0.1:4732/galley
REDIS_URL=redis://127.0.0.1:4779
S3_ENDPOINT=http://127.0.0.1:4770
S3_BUCKET=galley
SECRET_KEY=${r(32)}
WEB_URL=http://localhost:4700
API_URL=http://localhost:4710
MCP_URL=http://localhost:4720
SANDBOX_URL=http://127.0.0.1:4790
`, { mode: 0o600 });
    console.log('Created .env with new random secrets.');
  }
  for (const line of readFileSync(path, 'utf8').split('\n')) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(line); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]; }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) ensureEnv();
