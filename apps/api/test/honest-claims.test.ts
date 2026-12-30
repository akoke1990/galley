import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { lookup } from 'node:dns';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { unzipSync, strFromU8 } from 'fflate';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonicalJson, p, plainSignature, sha256 } from '@galley/ast';
import { encrypt, newToken } from '../src/crypto.js';
import { firstAdmin } from '../src/db/first-admin.js';
import { connect, t } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { buildServer, logged } from '../src/server.js';
import { EvidenceService } from '../src/services/evidence.js';
import { linkOpener } from '../src/services/link-opener.js';
import { dropDatabase, world, type Call, type World } from './helpers.js';

/** Galley may only say what it checked. Each test here takes a claim Galley makes and tries to catch it out. */
let w: World, admin: Call, marketer: Call, lead: Call, reviewer: Call, legal: Call, viewer: Call, lib: string;
beforeAll(async () => {
  w = await world({ campaigns: true });
  [admin, marketer, lead, reviewer, legal, viewer] = await Promise.all(['admin', 'marketer', 'lead', 'reviewer', 'legal', 'viewer'].map((u) => w.as(u))) as [Call, Call, Call, Call, Call, Call];
  lib = w.seeded.libraries.wealth_management!;
}, 60_000);
afterAll(async () => { await w?.close(); });

let n = 0;
const edit = async (id: string, save_version: number, text: string) => { const r = await marketer('PATCH', `/v1/emails/${id}/content`, { save_version, ops: [{ op: 'update_element', moduleId: 2, elementId: 3, patch: { content: [p(text)] } }] }); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.data.email; };
const approve = async (x: Call, id: string, content_hash: string, note?: string) => expect((await x('POST', `/v1/emails/${id}/review/decision`, { decision: 'approved', content_hash, ...(note ? { note } : {}) })).status).toBe(200);
/** A clean campaign. `upTo` is how many of the three stages colleagues have already signed. */
async function campaign(upTo = 3, review = true) {
  const made = (await marketer('POST', '/v1/emails', { name: `Claim ${++n}`, template_id: w.seeded.templates['Client invitation'], settings: { title: 'Claim', subject: 'Quarterly advisor summary', preheader: 'Review the latest portfolio guidance.' }, tracking: { utm_campaign: `claim-${n}` } })).body.data.email;
  const e = await edit(made.id, made.save_version, `Summary number ${n}, ready to check.`);
  if (review) expect((await marketer('POST', `/v1/emails/${e.id}/review`, { save_version: e.save_version })).status).toBe(200);
  for (const x of [lead, reviewer, legal].slice(0, review ? upTo : 0)) await approve(x, e.id, e.content_hash);
  return { id: e.id as string, hash: e.content_hash as string, version: e.save_version as number };
}
const config = (patch: Record<string, unknown>) => admin('PATCH', `/v1/libraries/${lib}/config`, patch);

describe('an approval record', () => {
  const evidence = (id: string, format = 'json', who = viewer) => who('GET', `/v1/emails/${id}/evidence?format=${format}`);
  const check = (record: unknown, files?: unknown, who = viewer) => who('POST', '/v1/evidence/check', { record, ...(files ? { files } : {}) });
  const issued = (id: string) => w.d.db.select().from(t.auditLog).where(and(eq(t.auditLog.action, 'email.evidence_issued'), eq(t.auditLog.targetId, id)));

  it('is refused for work nobody approved, in every format', async () => {
    const draft = await campaign(0, false), waiting = await campaign(2);
    for (const { id } of [draft, waiting]) for (const f of ['json', 'pdf', 'zip']) {
      const r = await evidence(id, f);
      expect(r.status, f).toBe(409); expect(r.body.error).toMatchObject({ code: 'RELEASE_BLOCKED', message: expect.stringMatching(/approv/i) });
    }
    expect(await issued(draft.id)).toEqual([]);
  });

  it('needs a new review once an update or a rule changes how the approved version comes out', async () => {
    const done = await campaign(), waiting = await campaign(1), view = async (id: string) => (await marketer('GET', `/v1/emails/${id}`)).body.data, again = (c: { id: string; version: number }) => marketer('POST', `/v1/emails/${c.id}/review`, { save_version: c.version });
    for (const c of [done, waiting]) { expect((await view(c.id)).review.redrawn).toBe(false); expect((await again(c)).status).toBe(409); }
    // What a new version of Galley does to work that was reviewed under the old one: same content, other HTML.
    for (const c of [done, waiting]) await w.d.db.update(t.reviews).set({ outputHash: sha256('as the last version drew it') }).where(eq(t.reviews.emailId, c.id));
    for (const c of [done, waiting]) expect((await view(c.id)).review.redrawn).toBe(true);
    const cause = 'The Brand Book, the library rules or a Galley update changed how this email renders';
    for (const path of ['export?format=html', 'evidence?format=json']) { const r = await marketer('GET', `/v1/emails/${done.id}/${path}`); expect([r.status, r.body.error.message]).toEqual([409, `${cause} after it was approved. Request review again.`]); }
    const no = await reviewer('POST', `/v1/emails/${waiting.id}/review/decision`, { decision: 'approved', content_hash: waiting.hash }); expect([no.status, no.body.error.message]).toEqual([409, `${cause}. Ask for a new review.`]);
    // Both can be sent again as they are, and everyone signs from the start.
    for (const c of [done, waiting]) {
      expect((await again(c)).status).toBe(200); const v = await view(c.id); expect(v).toMatchObject({ status: 'in_review', content_hash: c.hash, review: { redrawn: false } }); expect(v.review.stages.map((x: { decision: string | null }) => x.decision)).toEqual([null, null, null]);
      for (const x of [lead, reviewer, legal]) await approve(x, c.id, c.hash); expect((await evidence(c.id)).status).toBe(200);
    }
  });

  it('is refused once the approved version has changed', async () => {
    const c = await campaign(); expect((await evidence(c.id)).status).toBe(200);
    await edit(c.id, c.version, 'Changed after everyone signed.');
    expect((await evidence(c.id)).status).toBe(409);
  });

  it('checks quality again at that moment', async () => {
    const c = await campaign(), before = (await admin('GET', `/v1/libraries/${lib}`)).body.data.config.tracking;
    await config({ tracking: { ...before, params: [...before.params, { key: 'utm_term', required: true, level: 'campaign' }] } });
    try { const r = await evidence(c.id); expect(r.status).toBe(409); expect(r.body.error.message).toMatch(/A check blocks this: .+ is missing utm_term\. \d+ more are listed in Checks\./); } finally { await config({ tracking: before }); }
    const { body: { data } } = await evidence(c.id);
    expect(Math.abs(Date.now() - Date.parse(data.checks.checkedAt))).toBeLessThan(10_000);
  });

  it('lists only the rules that ran', async () => {
    const c = await campaign(), before = (await admin('GET', `/v1/libraries/${lib}`)).body.data.config.qa, rules = async () => (await evidence(c.id)).body.data.checks.rules.map((x: { rule: string }) => x.rule);
    expect(await rules()).toEqual(expect.arrayContaining(['contrast', 'voice', 'unsubscribe-missing', 'disclaimer-missing']));
    expect(await rules()).not.toContain('signature-size');
    await config({ qa: { ...before, voice: 'off', 'heading-order': 'off' } });
    try { const now = await rules(); expect(now).not.toContain('voice'); expect(now).not.toContain('heading-order'); expect(now).toContain('contrast'); } finally { await config({ qa: before }); }
  });

  it('says what the rules found', async () => {
    const c = await campaign(0, false), e = await edit(c.id, c.version, 'There is no obligation to book a review.');
    await marketer('POST', `/v1/emails/${c.id}/review`, { save_version: e.save_version }); for (const x of [lead, reviewer, legal]) await approve(x, c.id, e.content_hash);
    const spam = (await evidence(c.id)).body.data.checks.rules.find((x: { rule: string }) => x.rule === 'spam-trigger');
    expect(spam).toMatchObject({ blocks: false, findings: [{ message: expect.stringContaining('no obligation'), versions: [expect.any(String)] }] });
  });

  it('names who approved each stage, and who invited a guest', async () => {
    const c = await campaign(0); await approve(lead, c.id, c.hash, 'Ready for brand.'); await approve(reviewer, c.id, c.hash);
    const { token } = (await legal('POST', `/v1/emails/${c.id}/external-review`, { reviewer_name: 'Elena Rostova', reviewer_email: 'elena@counsel.example', can_approve: true, stage_key: 'legal' })).body.data;
    expect((await w.anon('POST', `/v1/ext-review/${token}/approve`, { decision: 'approved', content_hash: c.hash })).status).toBe(200);
    const { body: { data } } = await evidence(c.id);
    expect(data.approval.requestedBy).toBe('Sam Whitlock');
    expect(data.approval.stages).toEqual([
      { stage: expect.any(String), name: 'Theo Marchetti', invitedBy: null, at: expect.stringMatching(/Z$/), note: 'Ready for brand.' },
      { stage: expect.any(String), name: expect.any(String), invitedBy: null, at: expect.stringMatching(/Z$/), note: null },
      { stage: 'Legal and compliance', name: 'Elena Rostova', invitedBy: 'Jordan Pryce', at: expect.stringMatching(/Z$/), note: null },
    ]);
    expect(JSON.stringify(data)).not.toContain('@');
  });

  it('counts only drafts that were made, and says which platforms are stand-ins', async () => {
    const c = await campaign(), deploy = () => marketer('POST', `/v1/emails/${c.id}/deploy`, { connection_id: w.seeded.connections.klaviyo });
    await fetch(`${w.sandbox}/_fault/klaviyo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([{ status: 400, body: {} }]) });
    expect((await deploy()).status).toBe(502); expect((await evidence(c.id)).body.data.deployments).toEqual([]);
    expect((await deploy()).status).toBe(200);
    expect((await evidence(c.id)).body.data.deployments).toEqual([{ platform: expect.stringContaining('Klaviyo'), sandbox: true, externalId: expect.any(String), at: expect.stringMatching(/Z$/), readBack: true }]);
  });

  it('carries a seal nobody can make without the server’s key', async () => {
    const c = await campaign(), { seal, ...rest } = (await evidence(c.id)).body.data;
    expect(seal).toMatch(/^[0-9a-f]{64}$/); expect(seal).not.toBe(sha256(canonicalJson(rest)));
    expect((await check({ ...rest, seal })).body.data).toMatchObject({ genuine: true, current: true, logMatches: true });
    // Key order and spacing don't matter. Any other change does.
    expect((await check(Object.fromEntries(Object.entries({ ...rest, seal }).reverse()))).body.data.genuine).toBe(true);
    const forged = [
      { ...rest, seal, document: { ...rest.document, name: 'Another campaign' } },
      { ...rest, seal, approval: { ...rest.approval, stages: [{ ...rest.approval.stages[0], name: 'Someone Else' }, ...rest.approval.stages.slice(1)] } },
      { ...rest, seal, note: 'Added later' },
      { ...rest, seal, checks: { ...rest.checks, reviewer: 'Added deeper' } },
      { ...rest, document: { ...rest.document, name: 'Resealed' }, seal: sha256(canonicalJson({ ...rest, document: { ...rest.document, name: 'Resealed' } })) },
      { ...rest, seal: '0'.repeat(64) }, { ...rest }, { ...rest, seal: 42 }, {},
    ];
    for (const x of forged) { const r = await check(x); expect(r.status).toBe(200); expect(r.body.data, JSON.stringify(x).slice(0, 80)).toMatchObject({ genuine: false, reason: expect.any(String), record: null }); }
  });

  it('says plainly that older packs prove nothing', async () => {
    const old = { schemaVersion: 'galley.evidence.v1', document: { name: 'x' } }, r = await check({ ...old, seal: sha256(canonicalJson(old)) });
    expect(r.body.data).toMatchObject({ genuine: false, reason: expect.stringMatching(/older/i) });
  });

  it('belongs to one workspace', async () => {
    const c = await campaign(), record = (await evidence(c.id)).body.data, [u] = await w.d.db.select().from(t.users).where(eq(t.users.email, 'viewer@acme.example'));
    const actor = { tenantId: 'another', userId: u!.id, name: u!.name, role: u!.role, via: 'session' as const, scopes: [], libraryIds: [] };
    expect(await new EvidenceService(w.d, w.s.reviews, w.s.release).check(actor, { record, files: [] })).toMatchObject({ genuine: false, record: null });
  });

  it('keeps “issued here” apart from “still approved”, and notices a rewritten log', async () => {
    const c = await campaign(), record = (await evidence(c.id)).body.data;
    await edit(c.id, c.version, 'Changed after the record was issued.');
    expect((await check(record)).body.data).toMatchObject({ genuine: true, current: false, logMatches: true, record: { document: { id: c.id, version: c.version } } });
    const at = and(eq(t.auditLog.tenantId, w.seeded.tenantId), eq(t.auditLog.seq, record.auditLog.entries));
    await w.pool.query('alter table audit_log disable trigger all');
    try {
      await w.d.db.update(t.auditLog).set({ hash: 'f'.repeat(64) }).where(at);
      expect((await check(record)).body.data).toMatchObject({ genuine: true, logMatches: false });
      const other = await campaign(), r = await evidence(other.id); expect(r.status, 'nothing new is issued on a broken log').toBe(409); expect(r.body.error.message).toMatch(/audit log/i);
    } finally { await w.d.db.update(t.auditLog).set({ hash: record.auditLog.head }).where(at); await w.pool.query('alter table audit_log enable trigger all'); }
    expect((await admin('GET', '/v1/audit/verify')).body.data.valid).toBe(true);
  });

  it('lists every file it comes with, and the files are what reviewers saw', async () => {
    const id = w.seeded.emails.deposit!, r = await evidence(id, 'zip'); expect(r.status).toBe(200);
    const all = unzipSync(new Uint8Array(r.raw)), { 'evidence.json': json, ...others } = all, record = JSON.parse(strFromU8(json!)), print = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
    const held = Object.entries(others).map(([name, b]) => ({ name, sha256: print(b) }));
    expect(held).toEqual(expect.arrayContaining(record.files)); expect(record.files).toHaveLength(held.length);
    expect(Object.keys(others)).toContain('approval-record.pdf'); expect(strFromU8(others['approval-record.pdf']!.subarray(0, 5))).toBe('%PDF-');
    const pages = Object.keys(others).filter((x) => x.endsWith('.html')).sort(); expect(pages).toHaveLength(record.checks.versions.length);
    expect(strFromU8(others[pages.at(-1)!]!)).toBe((await marketer('GET', `/v1/emails/${id}/html`)).raw.toString());
    expect(strFromU8(others['as-reviewed/text-version.txt']!), 'approvers sign the text version too').toBe((await marketer('GET', `/v1/emails/${id}/plain-text`)).body.data.text);

    const good = (await check(record, held)).body.data; expect(good.genuine).toBe(true); expect(good.files.map((x: { result: string }) => x.result)).toEqual(held.map(() => 'matches'));
    const swapped = held.map((x) => (x.name === 'approval-record.pdf' ? { ...x, sha256: '0'.repeat(64) } : x));
    expect((await check(record, [...swapped, { name: 'extra.pdf', sha256: '1'.repeat(64) }])).body.data.files).toEqual(expect.arrayContaining([{ name: 'approval-record.pdf', result: 'changed' }, { name: 'extra.pdf', result: 'not_in_record' }]));
    expect((await check(record)).body.data.files.every((x: { result: string }) => x.result === 'not_given')).toBe(true);
  }, 30_000);

  it('is written in the audit log, with who asked for it', async () => {
    const c = await campaign(), r = await evidence(c.id, 'pdf'); expect(r.raw.subarray(0, 5).toString()).toBe('%PDF-'); expect(String(r.headers['content-disposition'])).toContain('approval-record');
    expect(await issued(c.id)).toEqual([expect.objectContaining({ actorName: 'Alex Lindqvist', data: expect.objectContaining({ format: 'pdf', contentHash: c.hash }) })]);
  });
});

describe('ready-made starting points', () => {
  it('are not offered: they came with invented results and a made-up company', async () => {
    for (const u of ['/v1/email-presets', '/v1/signatures/presets']) expect((await marketer('GET', u)).status, u).toBe(404);
    const r = await marketer('POST', '/v1/emails', { name: 'Old shortcut', library_id: lib, preset_key: 'product_launch' }); expect(r.status).toBe(422);
    const spec = (await w.anon('GET', '/docs/json')).raw.toString('utf8'); expect(spec).toContain('/v1/emails'); expect(spec).not.toMatch(/preset|blueprint/i);
  });

  it('leave a plain signature part that can pass review in a library with nothing for signatures', async () => {
    const target = w.seeded.libraries.retail_banking ?? Object.values(w.seeded.libraries).find((x) => x !== lib)!, before = (await admin('GET', `/v1/libraries/${target}`)).body.data;
    expect(before.modules.filter((m: { channels: string[] }) => m.channels.includes('signature'))).toEqual([]);
    expect((await admin('POST', '/v1/modules', plainSignature('signature_details', before.brand))).status).toBe(200);
    expect((await admin('POST', '/v1/modules/signature_details/publish', { update_policy: 'optional', library_ids: [target] })).status).toBe(200);
    const made = await admin('POST', '/v1/emails', { name: 'Company signature', library_id: target, channel: 'signature', modules: ['signature_details'] }); expect(made.status, JSON.stringify(made.body)).toBe(201);
    const e = made.body.data.email; expect(e.doc.modules.map((m: { key: string }) => m.key)).toEqual(['signature_details']);
    const qa = (await admin('POST', `/v1/emails/${e.id}/qa`)).body.data; expect(qa.issues.filter((i: { severity: string }) => i.severity === 'block')).toEqual([]); expect(qa.passed).toBe(true);
    expect((await admin('POST', `/v1/emails/${e.id}/review`, { save_version: e.save_version })).status).toBe(200);
  });
});

describe('the impact check', () => {
  const impact = (q = '', who = admin) => who('GET', `/v1/governance/blast-radius${q}`);
  const missing = (r: Awaited<ReturnType<typeof impact>>) => new Map<string, string[]>(r.body.data.missing_disclaimer_campaigns.map((x: { id: string; missing_disclaimers: string[] }) => [x.id, x.missing_disclaimers]));
  const books = async (patch: (d: { key: string; text: string; required: boolean }[]) => { key: string; text: string; required: boolean }[]) => {
    type Book = { id: string; version: number; data: { name: string; disclaimers: { key: string; text: string; required: boolean }[] } };
    const name = (await admin('GET', `/v1/libraries/${lib}`)).body.data.brand.name, read = async () => (await admin('GET', '/v1/brand-books')).body.data.find((x: Book) => x.data.name === name) as Book, was = (await read()).data;
    const save = async (data: unknown) => { const now = await read(), r = await admin('PUT', `/v1/brand-books/${now.id}`, { version: now.version, data }); expect(r.status, JSON.stringify(r.body)).toBe(200); };
    await save({ ...was, disclaimers: patch(structuredClone(was.disclaimers)) }); return () => save(was);
  };

  it('says when a key does not exist, instead of finding nothing', async () => {
    for (const [q, word] of [['library_id=no_such_library', 'library'], ['module_key=no_such_module', 'module'], ['disclaimer_key=no_such_disclaimer', 'disclaimer']] as const) {
      const r = await impact(`?${q}`); expect(r.status, q).toBe(404); expect(r.body.error.message).toContain(`no_such_${word}`); expect(r.body.error.message).toMatch(new RegExp(word));
    }
    // A key that exists somewhere, only not in the library asked about, is still not a clean answer.
    const elsewhere = (await admin('GET', '/v1/libraries')).body.data.find((x: { id: string }) => x.id !== lib).key;
    expect((await impact(`?library_id=${elsewhere}&disclaimer_key=no_such_disclaimer`)).status).toBe(404);
  });

  it('looks for one disclaimer when asked, and says what it compared', async () => {
    const undo = await books((d) => [...d, { key: 'claims_test', text: 'Words no campaign carries yet.', required: true }, { key: 'claims_optional', text: 'Nice to have.', required: false }]);
    try {
      const one = await impact('?disclaimer_key=claims_test'); expect(one.status).toBe(200);
      expect(one.body.data.compared).toMatchObject({ modules: false, disclaimers: ['claims_test'] }); expect(one.body.data.outdated_campaigns).toEqual([]);
      expect(one.body.data.missing_disclaimer_campaigns.length).toBeGreaterThan(0); expect(one.body.data.missing_disclaimer_campaigns.length).toBe(one.body.data.total_affected);
      for (const keys of missing(one).values()) expect(keys).toEqual(['claims_test']);
      const all = (await impact()).body.data; expect(all.compared.modules).toBe(true); expect(all.compared.disclaimers).toContain('claims_test'); expect(all.compared.disclaimers).not.toContain('claims_optional');
      const live = (await admin('GET', '/v1/emails?page_size=100')).body.data.filter((x: { channel: string }) => x.channel !== 'signature'); expect(all.compared.campaigns).toBe(live.length); expect(all.compared.libraries).toHaveLength(2);
      const optional = await impact('?disclaimer_key=claims_optional'); expect(optional.status).toBe(422); expect(optional.body.error.message).toMatch(/isn’t required/);
    } finally { await undo(); }
  });

  it('counts a disclaimer only where a reader would see it', async () => {
    const c = await campaign(0, false), text = 'Fees may apply to some accounts.', put = async (visible: boolean) => {
      const [row] = await w.d.db.select().from(t.emails).where(eq(t.emails.id, c.id)), doc = structuredClone(row!.doc), el = doc.modules[1]!.rows.flatMap((r) => r.columns.flatMap((x) => x.elements)).find((x) => x.id === 3)!;
      Object.assign(el, { content: [p(text)], visible }); await w.d.db.update(t.emails).set({ doc }).where(eq(t.emails.id, c.id));
    };
    const undo = await books((d) => [...d, { key: 'claims_fees', text, required: true }]);
    try {
      await put(true); expect(missing(await impact('?disclaimer_key=claims_fees')).has(c.id)).toBe(false);
      await put(false); expect(missing(await impact('?disclaimer_key=claims_fees')).get(c.id)).toEqual(['claims_fees']);
    } finally { await undo(); }
  });

  it('says how many campaigns use a module, and that it did not look at disclaimers', async () => {
    const r = await impact('?module_key=hero_image'); expect(r.status).toBe(200);
    expect(r.body.data.compared).toMatchObject({ modules: true, disclaimers: [], uses: { campaigns: expect.any(Number), signatures: 0 } }); expect(r.body.data.compared.uses.campaigns).toBeGreaterThan(0); expect(r.body.data.missing_disclaimer_campaigns).toEqual([]);
    // Saved but never published: a real module that nothing can use yet.
    const def = (await admin('GET', '/v1/modules')).body.data.find((m: { key: string }) => m.key === 'hero_image').published; await admin('POST', '/v1/modules', { ...def, key: 'claims_draft_only', name: 'Draft only' });
    expect((await impact('?module_key=claims_draft_only')).body.data.compared.uses).toEqual({ campaigns: 0, signatures: 0 });
  });

  it('never claims anything about disclaimers in signatures', async () => {
    await admin('POST', '/v1/modules', plainSignature('claims_signature', (await admin('GET', `/v1/libraries/${lib}`)).body.data.brand)); await admin('POST', '/v1/modules/claims_signature/publish', { update_policy: 'optional', library_ids: [lib] });
    const { id } = (await admin('POST', '/v1/emails', { name: 'Signature to compare', library_id: lib, channel: 'signature', modules: ['claims_signature'] })).body.data.email;
    expect((await impact()).body.data.affected_signatures.map((x: { id: string }) => x.id)).not.toContain(id);
    await admin('DELETE', `/v1/libraries/${lib}/modules/claims_signature`);
    const s = (await impact()).body.data.affected_signatures.find((x: { id: string }) => x.id === id); expect(s.issues[0]).toMatchObject({ key: 'claims_signature', rule: 'module-removed' }); expect(s).not.toHaveProperty('missing_disclaimers');
  });

  it('lists what it could not read instead of counting it as fine', async () => {
    const c = await campaign(0, false), [row] = await w.d.db.select().from(t.emails).where(eq(t.emails.id, c.id)), doc = structuredClone(row!.doc);
    (doc.modules[1] as { rows: unknown }).rows = null; await w.d.db.update(t.emails).set({ doc }).where(eq(t.emails.id, c.id));
    try { const r = await impact(); expect(r.status, JSON.stringify(r.body)).toBe(200); expect(r.body.data.not_checked).toEqual([expect.objectContaining({ id: c.id, name: expect.any(String) })]); } finally { await w.d.db.update(t.emails).set({ doc: row!.doc }).where(eq(t.emails.id, c.id)); }
  });
});

describe('the link check', () => {
  let outside: Server, inside: Server, at: string, port: number, visits = 0;
  const listen = async (x: Server) => { await new Promise<void>((ok) => x.listen(0, '127.0.0.1', ok)); return (x.address() as AddressInfo).port; };
  beforeAll(async () => {
    inside = createServer((_q, r) => { r.end('private'); }); inside.on('connection', () => { visits++; }); port = await listen(inside);
    const leadsTo: Record<string, string> = { '/meta': 'https://169.254.169.254/latest/meta-data/', '/port': `https://127.0.0.1:${port}/`, '/plain': `http://127.0.0.1:${port}/`, '/six': `https://[::1]:${port}/`, '/named': `https://intranet.example:${port}/`, '/ok2': '/ok' };
    outside = createServer((q, r) => { const to = leadsTo[q.url!]; r.writeHead(to ? 302 : q.url === '/ok' ? 200 : q.url === '/busy' ? 429 : 404, to ? { location: to } : {}); r.end(); });
    at = `http://127.0.0.1:${await listen(outside)}`;
    // Every name on this pretend internet belongs to a machine inside the network.
    w.d.net = { allow: [at], lookup: ((host: string, _o: object, cb: (e: Error | null, found?: object[]) => void) => (host === 'intranet.example' ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(Object.assign(new Error('no such name'), { code: 'ENOTFOUND' })))) as unknown as typeof lookup };
  });
  afterAll(async () => { delete w.d.net; await Promise.all([outside, inside].map((x) => new Promise((ok) => x.close(ok)))); });
  const checked = async (url: string, own?: string[]) => {
    const c = await campaign(0, false), [row] = await w.d.db.select().from(t.emails).where(eq(t.emails.id, c.id)), doc = structuredClone(row!.doc);
    const el = doc.modules.flatMap((m) => m.rows.flatMap((r) => r.columns.flatMap((x) => x.elements))).find((x) => x.type === 'button')!; (el as { url: string }).url = url; if (own) el.guardrails.allowedDomains = own; await w.d.db.update(t.emails).set({ doc }).where(eq(t.emails.id, c.id));
    const { body: { data } } = await marketer('POST', `/v1/emails/${c.id}/check-links`, {}); return { data, link: data.links.find((x: { url: string }) => x.url.startsWith(url.split('?')[0]!)) };
  };

  it('never reaches a private address, directly, by name or through a redirect', async () => {
    for (const url of [`https://127.0.0.1:${port}/`, `https://localhost:${port}/`, `https://[::1]:${port}/`, 'https://10.0.0.8/', `https://intranet.example:${port}/`]) expect((await checked(url)).link, url).toMatchObject({ state: 'not_checked', status: null, why: expect.stringContaining('isn’t public') });
    for (const path of ['/meta', '/port', '/six', '/named']) expect((await checked(`${at}${path}`)).link, path).toMatchObject({ state: 'not_checked', status: null, redirectCount: 1, why: expect.stringMatching(/^It redirects\. .*isn’t public/) });
    for (const url of [`http://127.0.0.1:${port}/`, `https://user:secret@127.0.0.1:${port}/`]) expect((await checked(url)).link, url).toMatchObject({ state: 'not_checked' });
    expect((await checked(`${at}/plain`)).link).toMatchObject({ state: 'not_checked', why: expect.stringContaining('https') });
    expect(visits).toBe(0);
  }, 30_000);

  it('accounts for every link and says nothing about the ones it did not open', async () => {
    const { data, link } = await checked(`${at}/ok2`); expect(link).toMatchObject({ state: 'works', status: 200, redirectCount: 1 });
    const { summary: x, links } = data; expect(x.works + x.broken + x.notChecked).toBe(x.total); expect(x.total).toBe(links.length);
    const platform = links.filter((l: { why: string }) => /email platform fills this in/.test(l.why)); expect(platform.length).toBeGreaterThan(0); for (const l of platform) expect(l).toMatchObject({ state: 'not_checked', missingTracking: [], domainAllowed: true });
    for (const l of links.filter((y: { kind: string }) => y.kind === 'image')) expect(l).toMatchObject({ domainAllowed: true });
    expect(links.find((l: { url: string }) => l.url.includes('acme.example'))).toMatchObject({ state: 'broken', why: 'There is no site at this address.' });
    expect(link.domainAllowed).toBe(false); expect((await checked(`${at}/ok`, ['127.0.0.1'])).link.domainAllowed).toBe(true); // a module can name its own sites
    expect((await checked(`${at}/busy`)).link).toMatchObject({ state: 'not_checked', status: 429 }); expect((await checked(`${at}/gone`)).link).toMatchObject({ state: 'broken', status: 404 });
  });

  it('opens the sandbox only while everything runs on this computer', async () => {
    const url = `${new URL(w.d.env.SANDBOX_URL).origin}/`, ask = (env = w.d.env) => linkOpener({ ...w.d, env })(url, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
    expect((await ask()).status).toBeGreaterThan(0); await expect(ask({ ...w.d.env, WEB_URL: 'https://galley.example' })).rejects.toMatchObject({ code: 'NOT_HTTPS' });
  });
});

describe('the sender check', () => {
  it('tells a missing record from a failed lookup, and gives no score', async () => {
    w.d.net = { resolveTxt: async (host) => { if (host === 'acme.example') return [['v=spf1 include:_spf.mail.example ~all']]; throw Object.assign(new Error('x'), { code: host.startsWith('_dmarc') ? 'ETIMEOUT' : 'ENOTFOUND' }); } };
    try {
      const r = (await marketer('GET', '/v1/deliverability/domain?domain=acme.example')).body.data;
      expect(r).toMatchObject({ domain: 'acme.example', spf: { state: 'found' }, dmarc: { state: 'not_looked_up' }, bimi: { state: 'none' }, dkim: { state: 'none' } }); expect(r).not.toHaveProperty('score');
      expect((await marketer('GET', '/v1/deliverability/domain?domain=acme.example&selectors=ok,not%20ok')).status).toBe(422);
    } finally { delete w.d.net; }
  });
});

describe('the connection check', () => {
  let wrong: Server, at: string, asked = 0;
  beforeAll(async () => { wrong = createServer((_q, r) => { asked++; r.writeHead(200, { 'content-type': 'application/json' }); r.end('{"ok":true,"access_token":"x"}'); }); await new Promise<void>((ok) => wrong.listen(0, '127.0.0.1', ok)); at = `http://127.0.0.1:${(wrong.address() as AddressInfo).port}`; });
  afterAll(async () => { await new Promise((ok) => wrong.close(ok)); });
  const verify = async (id: string) => (await admin('POST', `/v1/connections/${id}/verify`)).body.data;

  it('fails when something else answers at the address', async () => {
    const [row] = await w.d.db.insert(t.connections).values({ tenantId: w.seeded.tenantId, provider: 'braze', name: 'Wrong address', baseUrl: at, credentials: encrypt('{"apiKey":"k"}', w.d.env.SECRET_KEY), settings: {}, sandbox: false }).returning();
    expect(await verify(row!.id)).toMatchObject({ ok: false, state: 'failed', detail: expect.stringMatching(/not the way Braze does/) }); expect(asked).toBeGreaterThan(0);
    expect((await admin('POST', '/v1/settings/llm/verify', { provider: 'compatible', model: 'm-1', base_url: at })).body.data).toMatchObject({ ok: false, state: 'failed' });
  });

  it('says it was not checked rather than post, send or order something', async () => {
    const state = async (x: string) => JSON.stringify(await (await fetch(`${w.sandbox}/_state/${x}`)).json());
    for (const x of ['slack', 'teams', 'smtp', 'litmus'] as const) { const before = await state(x); expect(await verify(w.seeded.connections[x]!), x).toMatchObject({ ok: false, state: 'not_checked' }); expect(await state(x), x).toBe(before); }
  });

  it('does not pass a practice server off as the real platform', async () => {
    expect(await verify(w.seeded.connections.braze!)).toMatchObject({ ok: true, state: 'ok', detail: expect.stringMatching(/practice server answered, not the real platform/) });
  });
});

describe('running it for real', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url)), file = (x: string) => readFileSync(`${root}${x}`, 'utf8');

  it('keeps links that let people in out of both logs', () => {
    const proxy = file('deploy/Caddyfile'), [, find = '$^', put = ''] = /request>uri regexp `([^`]+)` `([^`]+)`/.exec(proxy) ?? [], hidden = (url: string) => url.replace(new RegExp(find, 'g'), put);
    for (const kind of ['shr', 'upl', 'xrv', 'new']) {
      const k = newToken(kind);
      for (const url of [`/share/${k}`, `/share/${k}/proof.pdf`, `/u/${k}`, `/review-guest/${k}`, `/v1/ext-review/${k}/comments`, `/v1/anything/${k}?a=b`]) { expect(hidden(url), url).not.toContain(k); expect(hidden(`/api${url}`), url).not.toContain(k); expect(logged({ method: 'GET', url }).url, url).not.toContain(k); }
    }
    // The code someone types to connect a device works for ten minutes.
    expect(hidden('/api/oauth/device/BCDF-GHJK')).toBe('/api/oauth/device/[hidden]'); expect(logged({ method: 'POST', url: '/oauth/device/BCDF-GHJK' }).url).toBe('/oauth/device/[hidden]');
    expect(hidden('/share/something-else/0.png')).toBe('/share/[hidden]/0.png'); expect(hidden('/api/v1/auth/sso/callback?code=s3cret&state=x')).not.toMatch(/s3cret/); expect(logged({ method: 'GET', url: '/v1/auth/sso/callback?code=s3cret' }).url).not.toMatch(/s3cret/);
    // What helps to find a fault stays readable.
    expect(hidden('/api/v1/emails/3f0c2a52-7a1e-4a53-9b0e-1d2f3a4b5c6d/review')).toBe('/api/v1/emails/3f0c2a52-7a1e-4a53-9b0e-1d2f3a4b5c6d/review');
    // The headers repeat such links, as Referer and Location. Errors are logged apart from requests, so the filter belongs on the logger that gets both.
    const [options = '', site = ''] = proxy.split(/^\{\$PUBLIC_DOMAIN\} \{$/m); expect(options).toMatch(/log \{[\s\S]*request>headers delete\n\s*resp_headers delete/); expect(site).toMatch(/^\s*log$/m); expect(site).not.toMatch(/^\s*log \{/m);
  });

  it.skipIf(!existsSync(`${root}.git`))('keeps production passwords and database copies out of Git', () => {
    const ignored = (x: string) => { try { execFileSync('git', ['check-ignore', '-q', '--no-index', x], { cwd: root }); return true; } catch { return false; } };
    for (const x of ['deploy/.env.prod', '.env', '.env.local', 'galley-pg-20270101T000000Z.dump']) expect(ignored(x), x).toBe(true); expect(ignored('deploy/.env.prod.example')).toBe(false);
  });

  it('gives a new server its first admin, once, with enough to start work', async () => {
    const name = `galley_test_first_${newToken('x').slice(2, 10).toLowerCase().replace(/[^a-z0-9]/g, '0')}`, url = w.d.env.DATABASE_URL.replace(/[^/]+$/, name), boss = new pg.Client({ connectionString: w.d.env.DATABASE_URL }); await boss.connect(); await boss.query(`create database ${name}`);
    await runMigrations(url); const { db, pool } = connect(url, 4), { app } = await buildServer({ ...w.d, db }), who = { email: 'Sam@Harbor.example', name: 'Sam Reed', company: 'Harbor & Pine' };
    try {
      const both = await Promise.allSettled([firstAdmin(db, w.d.env, who), firstAdmin(db, w.d.env, { ...who, email: 'other@harbor.example' })]); expect(both.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
      const link = both.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))[0]!, [person] = await db.select().from(t.users); expect(person).toMatchObject({ role: 'super_admin', passwordHash: null });
      await expect(firstAdmin(db, w.d.env, who)).rejects.toThrow(/already has a company/);
      const origin = 'http://localhost:4700', ask = async (method: 'GET' | 'POST', path: string, payload?: object, cookie = '') => { const r = await app.inject({ method, url: path, headers: { origin, cookie }, ...(payload ? { payload } : {}) }); return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, cookie: r.cookies.map((c) => `${c.name}=${c.value}`).join('; ') }; };
      expect((await ask('POST', '/v1/auth/login', { email: person!.email, password: '' })).status).not.toBe(200);
      expect((await ask('POST', '/v1/auth/password-link/use', { token: new URL(link.url).hash.slice(1), password: 'a long first password' })).status).toBe(200);
      const { cookie } = await ask('POST', '/v1/auth/login', { email: person!.email, password: 'a long first password' }); expect(cookie).toContain('=');
      const libs = (await ask('GET', '/v1/libraries', undefined, cookie)).body.data; expect(libs).toHaveLength(1); expect(libs[0].name).toBe('Harbor & Pine');
      const [book] = (await ask('GET', '/v1/brand-books', undefined, cookie)).body.data; expect(book.data).toMatchObject({ logos: [], disclaimers: [], prohibited: [] }); expect(JSON.stringify(book)).not.toMatch(/acme/i);
      const def = { key: 'notice', name: 'Notice', category: 'Content', rationale: 'One paragraph.', role: 'content', channels: ['email'], version: 1, updatePolicy: 'optional', style: {}, variations: [], rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', name: 'Text', content: [p('Hello')], style: { color: book.data.palette[0].hex, fontSize: 16 }, guardrails: {} }] }] }] };
      const saved = await ask('POST', '/v1/modules', def, cookie); expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const live = await ask('POST', '/v1/modules/notice/publish', { update_policy: 'optional', library_ids: [libs[0].id] }, cookie); expect(live.status, JSON.stringify(live.body)).toBe(200);
      const made = await ask('POST', '/v1/emails', { name: 'First', library_id: libs[0].id, modules: ['notice'] }, cookie); expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect((await ask('GET', '/v1/audit/verify', undefined, cookie)).body.data.valid).toBe(true);
    } finally { await app.close(); await pool.end(); await dropDatabase(boss, name); await boss.end(); }
  }, 60_000);
});
