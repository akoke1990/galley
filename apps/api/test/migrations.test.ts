import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';

const { ensureEnv } = (await import('../../../scripts/env.mjs' as string)) as { ensureEnv(): void };
const FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

interface Entry { idx: number; version: string; when: number; tag: string; breakpoints: boolean }
const journal = async () => (JSON.parse(await readFile(join(FOLDER, 'meta/_journal.json'), 'utf8')) as { entries: Entry[] }).entries;

/**
 * The migrator remembers only the newest date it applied and silently skips anything older. Two lines of work both added a 0007,
 * so a database can be in any of these states when it meets this version, and every one of them must end up the same.
 */
const STARTS: Record<string, (all: Entry[]) => { when: number; tag: string; file: string }[]> = {
  'an empty database': () => [],
  'the first public release': (all) => all.slice(0, 7).map((e) => ({ ...e, file: e.tag })),
  'the public release with sign-in services': (all) => all.slice(0, 8).map((e) => ({ ...e, file: e.tag })),
  'the v2 branch, before sign-in services': (all) => [...all.slice(0, 7).map((e) => ({ ...e, file: e.tag })), { when: 1798471200000, tag: '0007_v2_platform', file: '0008_v2_platform' }],
  'the v3 branch, before sign-in services': (all) => [...all.slice(0, 7).map((e) => ({ ...e, file: e.tag })), { when: 1798471200000, tag: '0007_v2_platform', file: '0008_v2_platform' }, { when: 1798474800000, tag: '0008_v3_features', file: '0009_v3_features' }],
};

let admin: pg.Client, dir: string;
const made: string[] = [];
beforeAll(async () => { ensureEnv(); admin = new pg.Client({ connectionString: process.env.DATABASE_URL }); await admin.connect(); dir = await mkdtemp(join(tmpdir(), 'galley-migrations-')); });
afterAll(async () => { for (const n of made) await admin.query(`drop database if exists ${n} with (force)`); await admin.end(); await rm(dir, { recursive: true, force: true }); });

async function fresh(): Promise<string> {
  const name = `galley_test_${randomBytes(5).toString('hex')}`;
  await admin.query(`create database ${name}`); made.push(name);
  return process.env.DATABASE_URL!.replace(/\/[^/]*$/, `/${name}`);
}
async function bring(url: string, steps: { when: number; tag: string; file: string }[]) {
  const folder = join(dir, randomBytes(4).toString('hex'));
  await mkdir(join(folder, 'meta'), { recursive: true });
  for (const s of steps) await cp(join(FOLDER, `${s.file}.sql`), join(folder, `${s.tag}.sql`));
  await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: steps.map((s, idx) => ({ idx, version: '7', when: s.when, tag: s.tag, breakpoints: true })) }));
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try { await migrate(drizzle(pool), { migrationsFolder: folder }); } finally { await pool.end(); }
}
async function shape(url: string) {
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try {
    const columns = await c.query(`select table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') as x from information_schema.columns where table_schema = 'public' order by 1`);
    const indexes = await c.query(`select indexdef as x from pg_indexes where schemaname = 'public' and indexname not like '%\\_key' and indexname not like '%\\_unique' order by 1`);
    const uniques = await c.query(`select conrelid::regclass || ' ' || contype::text || ' ' || pg_get_constraintdef(oid) as x from pg_constraint where connamespace = 'public'::regnamespace order by 1`);
    return { columns: columns.rows.map((r) => r.x as string), indexes: indexes.rows.map((r) => r.x as string), constraints: uniques.rows.map((r) => r.x as string) };
  } finally { await c.end(); }
}

describe('database updates', () => {
  it('are dated in order, so none can be skipped', async () => {
    const all = await journal();
    expect(all.map((e) => e.idx)).toEqual(all.map((_, i) => i));
    for (let i = 1; i < all.length; i++) expect(all[i]!.when, all[i]!.tag).toBeGreaterThan(all[i - 1]!.when);
  });

  it('bring every database a workspace can already have to the same place', async () => {
    const all = await journal(), ends: Record<string, Awaited<ReturnType<typeof shape>>> = {};
    const urls: string[] = [];
    for (const _ of Object.keys(STARTS)) urls.push(await fresh());
    await Promise.all(Object.entries(STARTS).map(async ([name, steps], i) => {
      const url = urls[i]!, before = steps(all);
      if (before.length) await bring(url, before);
      await runMigrations(url);
      ends[name] = await shape(url);
      await runMigrations(url); // Starting the app again changes nothing.
      expect(await shape(url), `${name}, run twice`).toEqual(ends[name]);
    }));
    const want = ends['an empty database']!;
    for (const table of ['sso_providers', 'password_links', 'ab_tests', 'external_review_links', 'signature_banners', 'sla_reminder_log']) expect(want.columns.some((c) => c.startsWith(`${table}.`)), table).toBe(true);
    for (const [name, got] of Object.entries(ends)) expect(got, name).toEqual(want);
  }, 60_000);

  it('send banners nobody approved back to draft, and give them the library their signature belongs to', async () => {
    const all = await journal(), url = await fresh(); await bring(url, all.filter((e) => e.idx < 11).map((e) => ({ ...e, file: e.tag })));
    const c = new pg.Client({ connectionString: url }); await c.connect();
    try {
      // Only the columns this update reads. Everything else about these rows is beside the point.
      await c.query('set session_replication_role = replica');
      const fill = async (table: string, values: Record<string, unknown>) => {
        const { rows } = await c.query(`select column_name as name, data_type as type from information_schema.columns where table_schema = 'public' and table_name = $1 and is_nullable = 'NO' and column_default is null`, [table]);
        const row: Record<string, unknown> = { ...Object.fromEntries((rows as { name: string; type: string }[]).map((x) => [x.name, x.type === 'jsonb' ? '{}' : x.type.includes('timestamp') ? new Date() : /int/.test(x.type) ? 0 : x.type === 'boolean' ? false : 'x'])), ...values }, names = Object.keys(row);
        await c.query(`insert into ${table} (${names.map((n) => `"${n}"`).join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
      };
      for (const id of ['one', 'two']) await fill('tenants', { id, slug: id });
      for (const id of ['retail', 'wealth']) await fill('libraries', { id, tenant_id: 'one', key: id });
      for (const [id, channel, library] of [['mail', 'email', 'retail'], ['sig', 'signature', 'wealth']]) await fill('emails', { id, tenant_id: 'one', channel, library_id: library, created_at: new Date() });
      for (const [id, tenant, status] of [['on', 'one', 'active'], ['held', 'one', 'paused'], ['old', 'one', 'archived'], ['alone', 'two', 'active']]) await fill('signature_banners', { id, tenant_id: tenant, status, created_by: 'someone' });
      await runMigrations(url);
      expect((await c.query('select id, status, library_id, edited_by, live from signature_banners order by id')).rows).toEqual([
        { id: 'alone', status: 'draft', library_id: null, edited_by: 'someone', live: null }, { id: 'held', status: 'draft', library_id: 'wealth', edited_by: 'someone', live: null },
        { id: 'old', status: 'archived', library_id: 'wealth', edited_by: 'someone', live: null }, { id: 'on', status: 'draft', library_id: 'wealth', edited_by: 'someone', live: null },
      ]);
    } finally { await c.end(); }
  }, 30_000);
});
