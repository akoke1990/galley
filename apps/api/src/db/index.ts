import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as base from './schema.js';
import * as signatures from './signatures.js';
const schema = { ...base, ...signatures };
export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export function connect(url: string): { db: Db; pool: pg.Pool } { const pool = new pg.Pool({ connectionString: url, max: 10 }); return { db: drizzle(pool, { schema }), pool }; }
export { schema as t };
