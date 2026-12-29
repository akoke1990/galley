// `pnpm password:link person@company.com`: prints a link for setting a new password. For whoever runs the server, when no super admin can get in.
import { env as readEnv } from '../env.js';
import { connect } from './index.js';
import { LINK_HOURS, linkByEmail } from '../services/passwords.js';
const email = process.argv.slice(2).find((x) => x.includes('@'));
if (!email) { console.error('Say whose: pnpm password:link person@company.com'); process.exit(1); }
const env = readEnv(), { db, pool } = connect(env.DATABASE_URL);
try { console.log(`Open this within ${LINK_HOURS} hours. It works once:\n${(await linkByEmail(db, env, email)).url}`); } catch (e) { console.error((e as Error).message); process.exitCode = 1; } finally { await pool.end(); }
