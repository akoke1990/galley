import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as base from './schema.js';
import * as signatures from './signatures.js';
import * as v2 from './v2.js';
const schema = { ...base, ...signatures, ...v2 };
export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** `lost` hears about a connection that drops, for example because the database restarts. Whatever was using it fails, and the next query opens a new one. */
export function connect(url: string, max = process.env.NODE_ENV === 'test' ? 4 : 10, lost: (e: Error) => void = () => undefined): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString: url, max });
  // Node stops the whole server at an error nobody listens for. The pool listens to a connection only while it is idle, so each one gets its own listener.
  pool.on('connect', (c) => c.on('error', lost)); pool.on('error', () => undefined);
  return { db: drizzle(pool, { schema }), pool };
}
export { schema as t };
