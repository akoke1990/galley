import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { ModuleDef, instantiate, p, type Doc, type RichBlock, type Run } from '@galley/ast';
import type { Actor } from '@galley/governance';
import { PROVIDERS, SANDBOX_ENTRA, sandboxConfig } from '@galley/connectors';
import type { z } from 'zod';
import { encrypt } from '../crypto.js';
import type { Deps } from '../deps.js';
import { services } from '../server.js';
import { audit } from '../services/audit.js';
import { sandboxAllowed } from '../services/sso.js';
import { COBALT, INK, SKY, SLATE, USERS, WHITE } from './demo.js';
import { t, type Db } from './index.js';

/** Sample signatures for the demo tenant. Every person, office and number is invented. */
type In = z.input<typeof ModuleDef>;
type El = In['rows'][number]['columns'][number]['elements'][number];
const link = (text: string, url: string): Run => ({ text, link: { url } }), line = (...runs: Run[]): RichBlock => ({ type: 'paragraph', runs });
const text = (id: number, name: string, content: RichBlock[], o: { size?: number; color?: string; max?: number } = {}): El => ({ id, type: 'text', name, content, style: { color: o.color ?? INK, fontSize: o.size ?? 13, lineHeight: 1.5 }, guardrails: { maxChars: o.max ?? 500, colors: [INK, SLATE, COBALT], fontSizes: [13, 14, 16, 18] } });
const contact = line(link('{{person.phone}}', 'tel:{{person.phone}}'), { text: '  |  ' }, link('{{person.mobile}}', 'tel:{{person.mobile}}')), mail = line(link('{{person.email}}', 'mailto:{{person.email}}')), more = line(link('Book a time with me', '{{person.booking}}'), { text: '  |  ' }, link('LinkedIn', '{{person.linkedin}}'));
const name = line({ text: '{{person.name}}', bold: true }, { text: ' ({{person.pronouns}})', color: SLATE });
const base = { category: 'Signature', role: 'content' as const, channels: ['signature' as const], version: 1, style: { background: WHITE, paddingY: 6, paddingX: 0 } };
const defs = (logo: string): ModuleDef[] => ([
  { ...base, key: 'sig_portrait', name: 'Details with photo', rationale: 'The person’s name, role and contact details beside their photo. Lines nobody filled in disappear.', rows: [{ columns: [
    { width: 20, elements: [{ id: 1, type: 'image', name: 'Photo', src: '{{person.photo}}', alt: 'Photo of {{person.name}}', width: 80, height: 80, style: { radius: 40 }, guardrails: { requireAlt: true } }] },
    { width: 5, elements: [{ id: 2, type: 'divider', name: 'Line', style: { color: COBALT, thickness: 2 } }] },
    { width: 75, elements: [text(3, 'Name', [name], { size: 16 }), text(4, 'Role', [line({ text: '{{person.title}}' }), line({ text: '{{person.department}}' })], { color: SLATE }), text(5, 'Contact', [contact, mail, line({ text: '{{person.address}}' }), more])] }] }] },
  { ...base, key: 'sig_plain', name: 'Details without photo', rationale: 'A shorter version for replies or teams that do not use photos.', rows: [{ columns: [{ width: 100, elements: [text(1, 'Name', [name], { size: 16 }), text(2, 'Role', [line({ text: '{{person.title}}, {{person.department}}' })], { color: SLATE }), text(3, 'Contact', [contact, mail, more])] }] }] },
  { ...base, key: 'sig_logo', name: 'Logo and website', rationale: 'The company logo with a link to the website.', rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'image', name: 'Logo', src: logo, alt: 'Acme Global Financial', width: 160, height: 32, url: 'https://www.acme.example', style: {}, guardrails: { locked: true, requireAlt: true } }] }] }] },
  { ...base, key: 'sig_banner', name: 'Campaign banner', rationale: 'One short message with a link. Give it a first and last day.', style: { background: SKY, paddingY: 12, paddingX: 16 }, backgrounds: [SKY, WHITE], rows: [{ columns: [{ width: 100, elements: [text(1, 'Message', [line({ text: 'Planning ahead: ', bold: true }, { text: 'three questions to bring to your next review. ' }, link('Read the guide', 'https://www.acme.example/insights/planning'))], { size: 14, max: 160 })] }] }] },
  { ...base, key: 'sig_legal', name: 'Legal text', rationale: 'The disclosure Legal requires. Add one copy per region and choose its countries.', rows: [{ columns: [{ width: 100, elements: [text(1, 'Disclosure', [p('Investing involves risk, including possible loss of principal. This message may contain confidential information. If you received it by mistake, please delete it and tell the sender.')], { color: SLATE, max: 700 })] }] }] },
] satisfies In[]).map((m) => ModuleDef.parse(m));

export const SAMPLE_OFFICES = [
  { name: 'Boston', address: '100 Harbor Street, Boston, MA 02110', country: 'US' }, { name: 'London', address: '8 Example Row, London EC2V 7AA', country: 'GB' },
  { name: 'Munich', address: 'Beispielstrasse 12, 80331 Munich', country: 'DE' }, { name: 'Toronto', address: '55 Sample Street West, Toronto, ON M5H 2N2', country: 'CA' },
];
/** Part of the sandbox HR system's list, a little out of date, so the first read from HR has something to show. */
const PEOPLE = `Employee ID,Email,Name,Job title,Department,Phone,Mobile,Office,Booking link,LinkedIn,Mail system
101,amara.osei@acme.example,Amara Osei,Senior Wealth Advisor,Advisory,+1 617 555 0131,+1 617 555 0190,Boston,https://www.acme.example/book/amara-osei,https://www.linkedin.com/in/example-amara,Google
102,felix.brandt@acme.example,Felix Brandt,Relationship Manager,Advisory,+49 89 5550 112,,Munich,,,Microsoft
103,priyanka.raghunathan-whitcombe@acme.example,Priyanka Raghunathan-Whitcombe,"Director, Trust and Estate Planning",Trust and Estate Services,+44 20 7946 0103,+44 7700 900103,London,https://www.acme.example/book/priyanka,,Microsoft
104,leo.tan@acme.example,Leo Tan,Client Service Associate,Client Service,,,Boston,,,Google
105,marguerite.dubois@acme.example,Marguerite Dubois,Assistant Branch Manager,Branches,+1 416 555 0144,,Toronto,,,Google
107,hana.kimura@acme.example,Hana Kimura,Chief Investment Officer,Investments,+44 20 7946 0107,,London,,https://www.linkedin.com/in/example-hana,Microsoft
108,gabriel.nwosu@acme.example,Gabriel Nwosu,Compliance Analyst,Legal and Compliance,+1 617 555 0118,,Boston,,,`;
const PHOTOS: Record<string, string> = { 'amara.osei': 'person-1', 'felix.brandt': 'person-2', 'priyanka.raghunathan-whitcombe': 'person-3' };
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

/**
 * Adds the samples to the demo tenant, once ever. Runs on every start, so it also reaches a demo made before signatures
 * existed. It is all one transaction: either every sample is there or none, and nothing that already exists is changed.
 */
export async function addSignatureSamples(d: Deps): Promise<{ added: boolean; signatureId?: string; approved?: boolean }> {
  return d.db.transaction(async (outer) => {
    const db = outer as unknown as Db, s = services({ ...d, db }), no = { added: false };
    const [tenant] = await db.select().from(t.tenants).where(eq(t.tenants.slug, 'acme')); if (!tenant?.setupDoneAt) return no;
    const tenantId = tenant.id, users = await db.select().from(t.users).where(and(eq(t.users.tenantId, tenantId), eq(t.users.disabled, false), inArray(t.users.email, USERS.map((u) => u.email))));
    const act = (key: string): Actor | undefined => { const d = USERS.find((u) => u.key === key)!, u = users.find((x) => x.email === d.email); return u && u.role === d.role ? { tenantId, userId: u.id, name: u.name, role: u.role, libraryIds: u.libraryIds, via: 'session', scopes: [] } : undefined; };
    const brand = act('brand') ?? act('admin'), [lib] = await db.select().from(t.libraries).where(and(eq(t.libraries.tenantId, tenantId), eq(t.libraries.key, 'wealth_management')));
    // A real company could be called Acme too. Without the demo's own people and library this is not the demo.
    if (!brand || !lib) return no;
    // Claims the one chance to add samples. The marker stays when someone deletes them, so they do not come back.
    await db.insert(t.signatureSettings).values({ tenantId }).onConflictDoNothing();
    const [mine] = await db.update(t.signatureSettings).set({ samplesAt: new Date() }).where(and(eq(t.signatureSettings.tenantId, tenantId), isNull(t.signatureSettings.samplesAt))).returning(); if (!mine) return no;

    // ---------- Modules and design ----------
    const [logo] = await db.select().from(t.assets).where(and(eq(t.assets.tenantId, tenantId), eq(t.assets.name, 'Acme logo, dark'))), all = defs(logo ? `asset:${logo.id}` : 'https://www.acme.example/logo.png').filter((m) => logo || m.key !== 'sig_logo');
    const taken = new Set((await db.select({ key: t.modules.key }).from(t.modules).where(and(eq(t.modules.tenantId, tenantId), inArray(t.modules.key, all.map((m) => m.key))))).map((m) => m.key)), fresh = all.filter((m) => !taken.has(m.key));
    let signatureId: string | undefined, approved = false;
    // Someone already uses one of these keys for a module of their own. Theirs stays, and the sample design is left out.
    if (!taken.size) {
      const at = (await db.select().from(t.libraryModules).where(eq(t.libraryModules.libraryId, lib.id))).length;
      await db.insert(t.modules).values(fresh.map((def) => ({ tenantId, key: def.key, version: 1, status: 'published' as const, def, createdBy: brand.userId })));
      await db.insert(t.libraryModules).values(fresh.map((m, i) => ({ libraryId: lib.id, moduleKey: m.key, position: at + i })));
      const get = (k: string) => all.find((m) => m.key === k)!, keys = ['sig_portrait', ...(logo ? ['sig_logo'] : []), 'sig_banner', 'sig_legal'], blank = (channel: 'signature', modules: Doc['modules']): Doc => ({ channel, lang: 'en-US', settings: { title: 'Signature with photo', subject: '', preheader: '' }, tracking: {}, modules });
      const [tpl] = await db.insert(t.templates).values([{ tenantId, libraryId: lib.id, name: 'Signature with photo', description: 'Photo, contact details, logo, banner and legal text.', doc: blank('signature', keys.map((k, i) => instantiate(get(k), i + 1))) }, { tenantId, libraryId: lib.id, name: 'Short signature', description: 'Contact details and legal text, without pictures.', doc: blank('signature', ['sig_plain', 'sig_legal'].map((k, i) => instantiate(get(k), i + 1))) }]).returning();
      const author = act('marketer') ?? brand, row = await s.docs.create(author, { name: 'Acme signature', templateId: tpl!.id }); signatureId = row.id;
      const legal = row.doc.modules.find((m) => m.key === 'sig_legal')!.id, banner = row.doc.modules.find((m) => m.key === 'sig_banner')!.id, words = (moduleId: number, t: string) => ({ op: 'update_element' as const, moduleId, elementId: 1, patch: { content: [p(t)] } });
      const { email } = await s.docs.write(author, row.id, { ops: [{ op: 'set_when', moduleId: banner, when: { from: day(-7), to: day(45) } }, { op: 'set_when', moduleId: legal, when: { others: true } }, { op: 'duplicate_module', moduleId: legal }, { op: 'duplicate_module', moduleId: legal }, { op: 'set_signature_meta', bannerCampaignKey: 'sig_banner' }] });
      const copies = email.doc.modules.filter((m) => m.key === 'sig_legal' && m.id !== legal).map((m) => m.id), done = await s.docs.write(author, row.id, { ops: [
        { op: 'set_when', moduleId: copies[0]!, when: { countries: ['DE', 'AT', 'CH'] } }, words(copies[0]!, 'Geldanlagen sind mit Risiken verbunden, auch mit dem möglichen Verlust des eingesetzten Kapitals. Diese Nachricht kann vertrauliche Angaben enthalten. Wenn Sie sie irrtümlich erhalten haben, löschen Sie sie bitte und informieren Sie den Absender.'),
        { op: 'set_when', moduleId: copies[1]!, when: { countries: ['GB', 'IE'] } }, words(copies[1]!, 'Capital at risk. The value of investments can go down as well as up, and you may get back less than you invest. This message may contain confidential information.')] });
      if (done.declined.length) throw new Error(`Sample signature was declined: ${done.declined.map((x) => x.message).join('; ')}`);
      // Approved by the same people and checks as any other design. Without them it stays a draft.
      const chain = [act('lead'), act('reviewer'), act('legal')];
      if (author.role === 'marketer' && chain.every((a) => a) && lib.config.approvalChain.map((x) => x.role).join() === chain.map((a) => a!.role).join()) {
        await s.reviews.request(author, row.id, done.email.saveVersion);
        for (const a of chain) await s.reviews.decide(a!, row.id, { decision: 'approved', contentHash: done.email.contentHash });
        approved = true;
      }
    }

    // ---------- People ----------
    const had = (await db.select({ id: t.employees.id }).from(t.employees).where(eq(t.employees.tenantId, tenantId)).limit(1)).length > 0;
    if (!had) {
      if (!mine.offices.length) await s.employees.saveSettings(brand, { offices: SAMPLE_OFFICES, selfFields: ['pronouns', 'mobile', 'booking', 'linkedin', 'photo'] });
      await s.employees.applyImport(brand, (await s.employees.previewCsv(brand, PEOPLE, false)).id);
      for (const e of await db.select().from(t.employees).where(eq(t.employees.tenantId, tenantId))) {
        const who = e.email.split('@')[0]!, art = PHOTOS[who];
        if (art) await s.employees.photo(brand, e.id, readFileSync(fileURLToPath(new URL(`../../seed/${art}.png`, import.meta.url))));
        // One on Google and one on Microsoft 365, so the pilot group covers both.
        if (who === 'amara.osei' || who === 'felix.brandt') await s.employees.update(brand, e.id, { pilot: true });
      }
      // Toronto has no signature and Gabriel no mail system on purpose, so the screens have gaps to point at.
      if (signatureId && !(await s.signatures.rules(db, tenantId)).length) await s.signatures.saveRules(brand, [{ emailId: signatureId, match: { offices: ['Boston', 'London', 'Munich'] } }]);
    }

    // ---------- Banner ----------
    const hadBanner = (await db.select({ id: t.signatureBanners.id }).from(t.signatureBanners).where(eq(t.signatureBanners.tenantId, tenantId)).limit(1)).length > 0;
    const [horizon] = await db.select().from(t.assets).where(and(eq(t.assets.tenantId, tenantId), eq(t.assets.name, 'Path to the horizon'))), picture = horizon ?? logo;
    if (!hadBanner && picture) {
      const { id, hash } = await s.banners.create(brand, { name: 'Year-end planning guide', libraryId: lib.id, assetId: picture.id, alt: 'Planning ahead: three questions to bring to your next review.', url: 'https://www.acme.example/insights/planning', from: day(-7), to: day(45), utm: 'signature-planning-guide' });
      // Signed by the same three people as the design. Without them it waits as a draft.
      const chain = [act('lead'), act('reviewer'), act('legal')];
      if (chain.every((a) => a) && lib.config.approvalChain.map((x) => x.role).join() === chain.map((a) => a!.role).join()) { await s.banners.ask(brand, id); for (const a of chain) await s.banners.decide(a!, id, { decision: 'approved', hash }); }
    }

    // ---------- Connections ----------
    const connected = new Set((await db.select({ p: t.connections.provider }).from(t.connections).where(eq(t.connections.tenantId, tenantId))).map((c) => c.p));
    for (const provider of ['bamboohr', 'googledirectory', 'entra', 'gmail'] as const) if (!connected.has(provider)) {
      const c = sandboxConfig(provider, d.env.SANDBOX_URL);
      await db.insert(t.connections).values({ tenantId, provider, name: `${PROVIDERS[provider].label} sandbox`, baseUrl: c.baseUrl, authUrl: c.authUrl ?? null, credentials: encrypt(JSON.stringify(c.credentials), d.env.SECRET_KEY), settings: c.settings, sandbox: true });
    }
    if (!mine.outlook && sandboxAllowed(d.env)) await db.update(t.signatureSettings).set({ outlook: { directoryId: SANDBOX_ENTRA.directoryId, clientId: SANDBOX_ENTRA.clientId } }).where(eq(t.signatureSettings.tenantId, tenantId));
    await audit(outer, { tenantId, userId: 'system', name: 'Demo setup', via: 'service', clientName: 'seed' }, 'signature_samples.added', { type: 'tenant', id: tenantId }, { modules: fresh.map((m) => m.key), approved });
    return { added: true, ...(signatureId ? { signatureId } : {}), approved };
  });
}
