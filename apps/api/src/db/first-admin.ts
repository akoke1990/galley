// `pnpm first-admin you@company.com "Your Name" "Company name"`: for a new server. Prints a link for choosing a password.
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { BrandBook, LibraryConfig } from '@galley/ast';
import { GalleyError } from '@galley/governance';
import { env as readEnv, type Env } from '../env.js';
import { audit } from '../services/audit.js';
import { directoryActor } from '../services/directory.js';
import { LINK_HOURS, makeLink } from '../services/passwords.js';
import { connect, t, type Db } from './index.js';

/**
 * Makes the company, its first super admin and one library. Libraries are only ever copied from another library, so without the first
 * one nobody could start. Its Brand Book is black and white and has no rules yet: those are for the company to write.
 */
export async function firstAdmin(db: Db, env: Env, x: { email: string; name: string; company: string }): Promise<{ url: string; expires_at: Date }> {
  const name = x.company.trim(), email = x.email.trim().toLowerCase();
  return db.transaction(async (tx) => {
    // Two runs at once would otherwise both find the server empty.
    await tx.execute(sql`lock table ${t.tenants} in exclusive mode`);
    if ((await tx.select().from(t.tenants).limit(1)).length) throw new GalleyError('INVALID_STATE', 'This server already has a company. Its super admins add people in Galley. If none of them can get in, make a link with password:link.');
    const [tenant] = await tx.insert(t.tenants).values({ name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'company', setupDoneAt: new Date() }).returning(), tenantId = tenant!.id;
    const [person] = await tx.insert(t.users).values({ tenantId, email, name: x.name.trim(), role: 'super_admin', passwordHash: null }).returning();
    const data = BrandBook.parse({ name, palette: [{ name: 'Black', hex: '#000000' }, { name: 'White', hex: '#FFFFFF' }], fonts: { heading: 'Arial, sans-serif', body: 'Arial, sans-serif' }, spacing: [0, 8, 16, 24, 32], logos: [], disclaimers: [], prohibited: [], allowedDomains: [email.split('@')[1]!], voice: { description: '', maxExclamations: 1, maxSentenceWords: 30, avoidAllCaps: true, preferred: [] }, variations: [] });
    const [book] = await tx.insert(t.brandBooks).values({ tenantId, name, data }).returning();
    const config = LibraryConfig.parse({ settings: { subject: { enabled: true, maxChars: 60 }, preheader: { enabled: true, maxChars: 100 }, title: { enabled: true, maxChars: 80 } }, languages: ['en-US'], tags: [], variationsMode: 'all', tracking: { enabled: false, params: [] }, segmentSetsEnabled: true, approvalChain: [{ key: 'brand', name: 'Brand', role: 'brand_admin', dueDays: 2 }] });
    const [library] = await tx.insert(t.libraries).values({ tenantId, key: 'main', name, region: '', brandBookId: book!.id, config }).returning();
    const who = directoryActor(tenantId, 'server command');
    await audit(tx, who, 'user.created', { type: 'user', id: person!.id }, { name: person!.name, role: person!.role, libraries: [] });
    await audit(tx, who, 'library.created', { type: 'library', id: library!.id }, { name });
    return makeLink(tx, env, who, person!);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [email = '', name = '', company = ''] = process.argv.slice(2);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name.trim() || !company.trim()) { console.error('Say who and for which company: first-admin you@company.com "Your Name" "Company name"'); process.exit(1); }
  const env = readEnv(), { db, pool } = connect(env.DATABASE_URL);
  try { console.log(`Open this within ${LINK_HOURS} hours to choose a password. It works once:\n${(await firstAdmin(db, env, { email, name, company })).url}`); } catch (e) { console.error((e as Error).message); process.exitCode = 1; } finally { await pool.end(); }
}
