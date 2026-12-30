import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { h, instantiate, p, type Doc, type SegmentSet } from '@galley/ast';
import type { Actor } from '@galley/governance';
import { PROVIDERS, SANDBOX_SSO, sandboxConfig, startSandbox } from '@galley/connectors';
import { encrypt, hashPassword } from '../crypto.js';
import type { Deps } from '../deps.js';
import { audit } from '../services/audit.js';
import type { ClientOp } from '../services/documents.js';
import { sealConnection } from '../services/release.js';
import { services } from '../server.js';
import { ART, LIBRARIES, PASSWORD, RETAIL_MODULES, SEGMENTS, SETS, SSO_GROUPS, TEMPLATES, USERS, WEALTH_MODULES, brandBook, modules } from './demo.js';
import { addSignatureSamples } from './demo-signatures.js';
import { t } from './index.js';

export interface Seeded { tenantId: string; actors: Record<string, Actor>; libraries: Record<string, string>; templates: Record<string, string>; emails: Record<string, string>; connections: Record<string, string>; sets: Record<string, string> }

/** Builds the demo tenant. Campaigns go through the same services as the app, so their approvals and history are real. */
export async function seed(d: Deps, opt: { campaigns?: boolean } = {}): Promise<Seeded | null> {
  const { db, env } = d;
  const [had] = await db.select().from(t.tenants).where(eq(t.tenants.slug, 'acme'));
  if (had && !had.setupDoneAt) throw new Error('An earlier setup stopped partway. Run `pnpm db:reset`, then start again.');
  if (had) return null;
  const s = services(d), [tenant] = await db.insert(t.tenants).values({ name: 'Acme Global Financial', slug: 'acme' }).returning(), tenantId = tenant!.id;
  const system = { tenantId, userId: 'system', name: 'Demo setup', via: 'service' as const, clientName: 'seed' };
  const passwordHash = await hashPassword(PASSWORD);
  const people = await db.insert(t.users).values(USERS.map((u) => ({ tenantId, email: u.email, name: u.name, role: u.role, passwordHash }))).returning();
  const by = Object.fromEntries(USERS.map((u) => [u.key, people.find((x) => x.email === u.email)!]));

  const art: Record<string, { src: string; bytes: number }> = {};
  for (const a of ART) {
    const row = await s.assets.store({ tenantId, userId: by.admin!.id, name: by.admin!.name, role: 'super_admin', libraryIds: [], via: 'session', scopes: [] }, { body: readFileSync(fileURLToPath(new URL(`../../seed/${a.key}.png`, import.meta.url))), name: a.name, alt: a.alt, approved: true });
    art[a.key] = { src: `asset:${row.id}`, bytes: row.bytes };
  }
  const defs = modules((k) => art[k]!), libraries: Record<string, string> = {}, sets: Record<string, string> = {}, templates: Record<string, string> = {}, connections: Record<string, string> = {};
  await db.transaction(async (tx) => {
    await tx.insert(t.modules).values(defs.map((def) => ({ tenantId, key: def.key, version: 1, status: 'published' as const, def, createdBy: by.brand!.id })));
    for (const l of LIBRARIES) {
      const wealth = l.key === 'wealth_management', data = brandBook((k) => art[k]!.src, wealth);
      const [book] = await tx.insert(t.brandBooks).values({ tenantId, name: data.name, data }).returning();
      const [lib] = await tx.insert(t.libraries).values({ tenantId, key: l.key, name: l.name, region: l.region, brandBookId: book!.id, config: l.config }).returning();
      libraries[l.key] = lib!.id;
      await tx.insert(t.libraryModules).values((wealth ? WEALTH_MODULES : RETAIL_MODULES).map((moduleKey, position) => ({ libraryId: lib!.id, moduleKey, position })));
    }
    const segs = await tx.insert(t.segments).values(SEGMENTS.map((x) => ({ tenantId, name: x.name, condition: x.condition }))).returning();
    for (const x of SETS) {
      const data: SegmentSet = { id: 'new', name: x.name, locked: true, segments: [...x.segments.map((k) => { const n = SEGMENTS.find((q) => q.key === k)!.name, r = segs.find((q) => q.name === n)!; return { id: r.id, name: r.name, condition: r.condition }; }), { id: 'fallback', name: x.fallback, condition: null }] };
      const [row] = await tx.insert(t.segmentSets).values({ tenantId, name: x.name, data, libraryIds: x.libraries.map((k) => libraries[k]!) }).returning();
      sets[x.name] = row!.id;
    }
    for (const x of TEMPLATES) {
      const lib = LIBRARIES.find((l) => l.key === x.library)!, keys = x.channel === 'email' ? [lib.config.fixedHeader!, ...x.modules, lib.config.fixedFooter!] : x.modules;
      const doc: Doc = { channel: x.channel, lang: 'en-US', settings: { title: x.name, subject: '', preheader: '' }, tracking: {}, modules: keys.map((k, i) => instantiate(defs.find((m) => m.key === k)!, i + 1)) };
      const [row] = await tx.insert(t.templates).values({ tenantId, libraryId: libraries[x.library]!, name: x.name, description: x.description, doc }).returning();
      templates[x.name] = row!.id;
    }
    for (const provider of ['sfmc', 'marketo', 'braze', 'ajo', 'eloqua', 'klaviyo', 'resend', 'postmark', 'smtp', 'veeva', 'workfront', 'asana', 'jira', 'linear', 'aem', 'mailgun', 'wordpress', 'slack', 'teams', 'litmus', 'eoa', 'workday', 'rippling', 'okta'] as const) {
      const c = sandboxConfig(provider, env.SANDBOX_URL);
      const [row] = await tx.insert(t.connections).values({ tenantId, provider, name: `${PROVIDERS[provider].label} sandbox`, ...sealConnection(provider, c.baseUrl, c.credentials, env.SECRET_KEY), authUrl: c.authUrl ?? null, settings: c.settings, sandbox: true, libraryIds: provider === 'braze' ? [libraries.retail_banking!] : [] }).returning();
      connections[provider] = row!.id;
    }
    // Offered next to password sign-in, not instead of it. The API ignores it unless the web app runs on this computer.
    await tx.insert(t.ssoConfigs).values({ tenantId, createPeople: true, groupMap: SSO_GROUPS.map((g) => ({ group: g.group, role: g.role, library_ids: g.library ? [libraries[g.library]!] : [] })) });
    await tx.insert(t.ssoProviders).values({ tenantId, issuer: `${new URL(env.SANDBOX_URL).origin}${SANDBOX_SSO.path}`, clientId: SANDBOX_SSO.clientId, clientSecret: encrypt(SANDBOX_SSO.clientSecret, env.SECRET_KEY), enabled: true, groupsClaim: SANDBOX_SSO.groupsClaim });
    await tx.insert(t.ssoDomains).values({ domain: 'acme.example', tenantId });
    await tx.insert(t.llmConfigs).values({ tenantId, provider: 'mock', model: 'sample' });
    await tx.update(t.users).set({ libraryIds: [libraries.retail_banking!] }).where(eq(t.users.id, by.retail!.id));
    await audit(tx, system, 'tenant.created', { type: 'tenant', id: tenantId }, { modules: defs.length, libraries: LIBRARIES.map((l) => l.name), templates: TEMPLATES.map((x) => x.name), segmentSets: SETS.map((x) => x.name) });
  });
  const actors = Object.fromEntries(USERS.map((u) => [u.key, { tenantId, userId: by[u.key]!.id, name: u.name, role: u.role, libraryIds: u.library ? [libraries[u.library]!] : [], via: 'session', scopes: [] } satisfies Actor])) as Record<string, Actor>;
  const emails: Record<string, string> = {}, out: Seeded = { tenantId, actors, libraries, templates, emails, connections, sets };
  const finish = async () => { await db.update(t.tenants).set({ setupDoneAt: new Date() }).where(eq(t.tenants.id, tenantId)); return out; };
  if (opt.campaigns === false) return finish();

  // ---------- Campaigns ----------
  const { marketer, retail, lead, reviewer, legal } = actors as Record<'marketer' | 'retail' | 'lead' | 'reviewer' | 'legal', Actor>;
  const edit = async (a: Actor, id: string, ops: ClientOp[]) => { const r = await s.docs.write(a, id, { ops }); if (r.declined.length) throw new Error(`Seed content was declined: ${r.declined.map((x) => `${x.path}: ${x.message}`).join('; ')}`); return r.email; };
  const set = (moduleId: number, elementId: number, patch: Extract<ClientOp, { op: 'update_element' }>['patch']): ClientOp => ({ op: 'update_element', moduleId, elementId, patch });
  const approve = async (id: string, who: Actor[], note?: string) => { for (const a of who) { const { row } = await s.docs.read(a, id); await s.reviews.decide(a, id, { decision: 'approved', contentHash: row.contentHash, note }); } };
  const tiers = await db.select().from(t.segmentSets).where(eq(t.segmentSets.id, sets['Wealth Tiers']!)), [hnw, affluent] = tiers[0]!.data.segments;

  // Draft with audience versions and an open comment
  const review = await s.docs.create(marketer, { name: 'Year-end planning review', templateId: templates['Client invitation'], tags: ['planning'] });
  emails.review = review.id;
  await edit(marketer, review.id, [
    { op: 'update_settings', title: 'Year-end planning review', subject: 'Your year-end planning review', preheader: 'Choose a time to meet with your advisor before December 31.' }, { op: 'set_tracking', values: { utm_campaign: 'year-end-review' } },
    set(2, 2, { content: [h(1, 'Review your plan before year end')] }), set(2, 3, { content: [p('Spend 45 minutes with your advisor on cash needs, tax-aware giving and beneficiaries.')] }),
    { op: 'apply_segment_set', moduleId: 2, segmentSetId: sets['Wealth Tiers']!, segments: [
      { segment: hnw!.id, elements: [{ id: 2, patch: { content: [h(1, 'A private review of your full plan')] } }, { id: 3, patch: { content: [p('Meet with your dedicated advisor and an estate specialist, in person or by video.')] } }, { id: 4, patch: { label: 'Arrange a private review' } }] },
      { segment: affluent!.id, elements: [{ id: 3, patch: { content: [p('Meet with an advisor to compare your savings with your retirement goals.')] } }] }] },
    { op: 'apply_segment_set', moduleId: 5, segmentSetId: sets['Wealth Tiers']!, segments: [{ segment: hnw!.id, elements: [{ id: 2, patch: { content: [h(2, 'Your dedicated advisor')] } }, { id: 4, patch: { label: 'Message your advisor' } }] }] },
  ]);
  await s.reviews.comment(lead, review.id, { body: 'Can we say how long the review takes in the first paragraph for High Net Worth clients too?', moduleId: 2, elementId: 3 });
  await s.docs.qa(marketer, review.id);

  // Waiting on Legal
  const market = await s.docs.create(marketer, { name: 'Quarterly market commentary', libraryId: libraries.wealth_management, moduleKeys: ['hero_statement', 'image_article', 'checklist', 'cta_band'], tags: ['market-commentary'] });
  emails.market = market.id;
  await edit(marketer, market.id, [
    { op: 'update_settings', title: 'Quarterly market commentary', subject: 'Three things to know this quarter', preheader: 'Interest rates, diversification and your cash reserve.' }, { op: 'set_tracking', values: { utm_campaign: 'q1-commentary' } },
    set(3, 2, { content: [h(2, 'Why diversification matters')] }), set(3, 3, { content: [p('Holding different kinds of assets can soften the effect of any single market move.')] }), set(3, 4, { label: 'Read about diversification', url: 'https://www.acme.example/insights/diversification' }),
    set(4, 1, { content: [h(2, 'Questions for your advisor')] }), set(4, 2, { content: [{ type: 'list', ordered: false, items: [[{ text: 'Is my cash reserve still the right size?' }], [{ text: 'Has my timeline changed?' }], [{ text: 'Do I need to rebalance?' }]] }] }),
    set(5, 1, { content: [h(2, 'Talk it through with us')] }),
  ]);
  await s.reviews.request(marketer, market.id, 2); await approve(market.id, [lead, reviewer]);

  // Approved, with a linked translation
  const workshop = await s.docs.create(marketer, { name: 'Retirement income workshop', templateId: templates['Client invitation'], tags: ['events'] });
  emails.workshop = workshop.id;
  await edit(marketer, workshop.id, [
    { op: 'update_settings', title: 'Retirement income workshop', subject: 'Join our retirement income workshop', preheader: 'A free online session on turning savings into income.' }, { op: 'set_tracking', values: { utm_campaign: 'income-workshop' } },
    set(2, 1, { src: art.meeting!.src, alt: 'An advisor and a client reviewing a plan at a table' }), set(2, 2, { content: [h(1, 'Turn savings into steady income')] }), set(2, 3, { content: [p('Join our planners online for a 40-minute session with time for questions.')] }), set(2, 4, { label: 'Save your place', url: 'https://www.acme.example/events/income-workshop' }),
    set(3, 1, { content: [p('Hello {{first_name|there}},'), p('If you plan to retire in the next ten years, this session will help you estimate income and expenses.')] }),
    set(4, 1, { content: [h(2, 'What we will cover')] }), set(4, 2, { content: [{ type: 'list', ordered: false, items: [[{ text: 'Estimating your monthly spending' }], [{ text: 'When to claim Social Security' }], [{ text: 'Planning for health costs' }]] }] }),
    set(6, 1, { content: [h(2, 'Join us online')] }), set(6, 2, { label: 'Save your place', url: 'https://www.acme.example/events/income-workshop' }),
  ]);
  const [es] = await s.docs.localize(marketer, workshop.id, ['es-US']);
  emails.workshopEs = es!.id;
  await edit(marketer, es!.id, [{ op: 'update_settings', subject: 'Taller sobre ingresos para la jubilación', preheader: 'Una sesión gratuita en línea.' }, set(2, 2, { content: [h(1, 'Convierta sus ahorros en ingresos')] }), set(2, 3, { content: [p('Acompañe a nuestros planificadores en una sesión en línea de 40 minutos.')] }), set(2, 4, { label: 'Reserve su lugar' })]);
  const wk2 = await edit(marketer, workshop.id, [set(6, 1, { content: [h(2, 'Join us online in February')] })]);
  await s.reviews.request(marketer, workshop.id, wk2.saveVersion); await approve(workshop.id, [lead, reviewer, legal]);

  // Deployed to a sandbox
  const deposit = await s.docs.create(retail, { name: 'Mobile deposit limits', templateId: templates['Service update'], tags: ['service'] });
  emails.deposit = deposit.id;
  const dep = await edit(retail, deposit.id, [
    { op: 'update_settings', title: 'Higher mobile deposit limits', subject: 'Your mobile deposit limits are going up', preheader: 'Deposit larger checks from your phone starting February 1.' }, { op: 'set_tracking', values: { utm_campaign: 'deposit-limits' } },
    set(2, 1, { src: art['mobile-deposit']!.src, alt: 'A phone showing the Acme app beside a paper check' }), set(2, 2, { content: [h(1, 'Deposit larger checks by phone')] }), set(2, 3, { content: [p('Starting February 1, you can deposit more each day in the Acme app.')] }), set(2, 4, { label: 'Open mobile deposit', url: 'https://www.acme.example/mobile/deposit' }),
    set(3, 1, { variables: { label: 'Service update', message: 'New limits apply automatically. You do not need to do anything.' } }),
    set(5, 1, { content: [h(2, 'Make your first deposit')] }), set(5, 2, { content: [{ type: 'list', ordered: true, items: [[{ text: 'Sign the back of the check.' }], [{ text: 'Photograph both sides in the app.' }], [{ text: 'Keep the check until the deposit clears.' }]] }] }),
  ]);
  await s.reviews.request(retail, deposit.id, dep.saveVersion); await approve(deposit.id, [reviewer, legal]);
  await s.release.deploy(retail, deposit.id, connections.braze!);

  // Changes requested
  const welcome = await s.docs.create(retail, { name: 'New checking welcome', libraryId: libraries.retail_banking, moduleKeys: ['hero_image', 'two_features', 'steps', 'cta_band'], tags: ['onboarding'] });
  emails.welcome = welcome.id;
  const wel = await edit(retail, welcome.id, [
    { op: 'update_settings', title: 'Welcome to Everyday Checking', subject: 'Welcome to Everyday Checking', preheader: 'Three quick steps to set up your account.' }, { op: 'set_tracking', values: { utm_campaign: 'checking-welcome' } },
    set(2, 1, { src: art.home!.src, alt: 'A white house between two trees' }), set(2, 2, { content: [h(1, 'Welcome. Let us get you set up')] }), set(2, 3, { content: [p('Your new account is open. Set up direct deposit and alerts in a few minutes.')] }), set(2, 4, { label: 'Set up your account', url: 'https://www.acme.example/checking/start' }),
    set(3, 1, { content: [h(2, 'Direct deposit')] }), set(3, 2, { content: [p('Send your pay straight to your account.')] }), set(3, 3, { label: 'Set up direct deposit', url: 'https://www.acme.example/direct-deposit' }), set(3, 4, { content: [h(2, 'Account alerts')] }), set(3, 5, { content: [p('Get a message when your balance is low.')] }), set(3, 6, { label: 'Choose your alerts', url: 'https://www.acme.example/alerts' }),
    set(4, 2, { content: [{ type: 'list', ordered: true, items: [[{ text: 'Download the Acme app.' }], [{ text: 'Turn on alerts.' }], [{ text: 'Share your account number with your employer.' }]] }] }), set(5, 1, { content: [h(2, 'Need a hand?')] }), set(5, 2, { label: 'Talk to a banker', url: 'https://www.acme.example/contact' }),
  ]);
  await s.reviews.request(retail, welcome.id, wel.saveVersion);
  await s.reviews.decide(reviewer, welcome.id, { decision: 'changes_requested', contentHash: (await s.docs.read(reviewer, welcome.id)).row.contentHash, note: 'Name the account in the headline so new clients know which one this is about.' });

  // Landing page
  const page = await s.docs.create(marketer, { name: 'Planning review request page', templateId: templates['Request page'], tags: ['planning'] });
  emails.page = page.id;
  await edit(marketer, page.id, [{ op: 'update_settings', title: 'Request a planning review' }, { op: 'set_tracking', values: { utm_campaign: 'year-end-review', utm_medium: 'web' } }, set(2, 2, { content: [{ type: 'list', ordered: true, items: [[{ text: 'Send the form below.' }], [{ text: 'We confirm a time within two business days.' }], [{ text: 'Meet by video or in a branch.' }]] }] })]);
  await s.docs.qa(marketer, page.id);
  return finish();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [{ connect }, { env }, { s3Storage }] = await Promise.all([import('./index.js'), import('../env.js'), import('../storage.js')]);
  const e = env(), { db, pool } = connect(e.DATABASE_URL), storage = s3Storage(e);
  await storage.init();
  // The deployed campaign needs the platform sandbox. Start one if it is not already running.
  const up = await fetch(`${e.SANDBOX_URL}/_state/braze`).then(() => true, () => false), box = up ? null : await startSandbox({ port: Number(new URL(e.SANDBOX_URL).port) });
  const d: Deps = { db, env: e, storage, queue: { add: async () => undefined as never } }, r = await seed(d), more = await addSignatureSamples(d);
  console.log(r ? `Demo tenant ready: ${Object.keys(r.emails).length} campaigns, ${USERS.length} people.` : more.added ? 'Demo tenant already exists. Sample signatures were added to it.' : 'Demo tenant already exists. Nothing changed.');
  await box?.close(); await pool.end();
}
