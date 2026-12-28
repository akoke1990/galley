import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import { connect } from './index.js';
export const runMigrations = async (url: string) => { const { db, pool } = connect(url); try { await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../migrations', import.meta.url)) }); } finally { await pool.end(); } };
if (process.argv[1] === fileURLToPath(import.meta.url)) { await runMigrations(process.env.DATABASE_URL!); console.log('Migrations applied.'); }
