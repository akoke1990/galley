import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AxeBuilder } from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { WEB } from '../env.js';
import { canvas, choices, choose, expect, saved, test } from './kit.js';

// The browser app's own ZIP reader, so no second one is needed here.
const { strFromU8, strToU8, unzipSync, zipSync } = createRequire(new URL('../../apps/web/package.json', import.meta.url))('fflate') as typeof import('../../apps/web/node_modules/fflate');
const INBOXES = ['Gmail Desktop', 'Apple Mail iOS', 'Outlook Desktop'];
const SHOTS = fileURLToPath(new URL('../test-results/shots', import.meta.url));
const shot = (name: string) => {
  mkdirSync(SHOTS, { recursive: true });
  return join(SHOTS, name);
};

// Valid 1x1 PNG buffer used in-memory to exercise the circular headshot cropper without touching disk.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** For a field that saves when the cursor leaves it. */
const fillThenLeave = async (box: Locator, v: string) => { await box.fill(v); await box.blur(); };

async function clean(p: Page, at: string) {
  await p.waitForTimeout(400);
  const r = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .exclude('iframe')
    .analyze();
  expect(r.violations.map((v) => `${at}: ${v.id} (${v.nodes[0]?.target?.join(' ') ?? ''})`)).toEqual([]);
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    `${at}: horizontal overflow`,
  ).toBeLessThanOrEqual(0);
}

/** Every visible button or link in solid green (--color-act). Matches layout.spec.ts. */
const solid = (p: Page) =>
  p.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.background = 'var(--color-act)';
    document.body.append(probe);
    const green = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return [...document.querySelectorAll<HTMLElement>('main a, main button, main article span, [role=dialog] button')]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return (
          r.height >= 30 &&
          r.width >= 44 &&
          getComputedStyle(e).backgroundColor === green &&
          getComputedStyle(e).visibility === 'visible'
        );
      })
      .map((e) => e.innerText.trim());
  });

/** Creates a fresh draft campaign in Wealth Management without touching seeded campaigns. */
async function makeDraft(
  p: Page,
  name: string,
  opts?: { subject?: string; preheader?: string; utmCampaign?: string },
) {
  const libs = (await (await p.request.get('/api/v1/libraries')).json()).data as { id: string; key: string }[];
  const wm = libs.find((l) => l.key === 'wealth_management')!;
  const lib = (await (await p.request.get(`/api/v1/libraries/${wm.id}`)).json()).data as {
    templates: { id: string; name: string }[];
  };
  const tpl = lib.templates.find((t) => t.name === 'Client invitation')!;
  const created = await p.request.post('/api/v1/emails', {
    headers: { origin: WEB },
    data: { name, template_id: tpl.id },
  });
  expect(created.status()).toBe(201);
  const { email } = (await created.json()).data as { email: { id: string; save_version: number } };

  const ops: unknown[] = [];
  if (opts?.subject || opts?.preheader) {
    ops.push({
      op: 'update_settings',
      ...(opts.subject ? { subject: opts.subject } : {}),
      ...(opts.preheader ? { preheader: opts.preheader } : {}),
    });
  }
  if (opts?.utmCampaign) {
    ops.push({ op: 'set_tracking', values: { utm_campaign: opts.utmCampaign } });
  }
  if (ops.length) {
    const patched = await p.request.patch(`/api/v1/emails/${email.id}/content`, {
      headers: { origin: WEB },
      data: { save_version: email.save_version, ops },
    });
    expect(patched.status()).toBe(200);
  }
  return email.id;
}

async function archiveEmail(p: Page, id: string) {
  const res = await p.request.patch(`/api/v1/emails/${id}`, {
    headers: { origin: WEB },
    data: { archived: true },
  });
  expect(res.status()).toBe(200);
}

async function findEmailByName(p: Page, name: string) {
  const list = (await (await p.request.get('/api/v1/emails?page_size=100')).json()).data as {
    id: string;
    name: string;
  }[];
  const found = list.find((e) => e.name === name);
  expect(found, `Seeded email "${name}" should exist`).toBeTruthy();
  return found!.id;
}

test('1. a new campaign starts from the library’s own templates, and nothing in them is invented', async ({ as }) => {
  const p = await as('marketer');
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  let createdId: string | null = null;

  try {
    await p.goto('/new', { waitUntil: 'networkidle' });
    const ways = p.getByRole('group', { name: 'How do you want to start?' }).getByRole('radio');
    await expect(ways).toHaveCount(3);
    await choose(p.getByLabel('Library', { exact: true }), 'Wealth Management');
    await p.getByRole('radio', { name: /^From a template/ }).check();
    await choose(p.getByLabel('Template', { exact: true }), 'Client invitation');
    await p.getByLabel('Campaign name').fill('V3 From A Template');
    await expect.poll(() => solid(p)).toEqual(['Create draft']);
    await clean(p, 'new from a template 1440');
    await p.setViewportSize({ width: 390, height: 844 });
    await clean(p, 'new from a template 390');
    await p.setViewportSize({ width: 1440, height: 900 });

    await p.getByRole('button', { name: 'Create draft' }).click();
    await p.waitForURL(/\/emails\/[0-9a-z]{16,}$/i);
    createdId = new URL(p.url()).pathname.split('/').pop()!;
    await expect(p.getByRole('heading', { level: 1, name: 'V3 From A Template' })).toBeVisible();
    await expect(canvas(p).locator('h1')).toBeVisible();
    // The starter designs this replaced came with results and quotes nobody had given.
    await expect(canvas(p).locator('body')).not.toContainText(/\d+% faster|Workspace Analytics/);
    expect(errors).toEqual([]);
  } finally {
    if (createdId) await archiveEmail(p, createdId);
    await p.close();
  }
});

test('2. visual module studio live client-side editing, previews, compliance badge and screenshot', async ({ as }) => {
  const p = await as('brand');
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));

  try {
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto('/admin/modules', { waitUntil: 'networkidle' });
    await expect(p.getByRole('heading', { level: 1, name: 'Modules' })).toBeVisible();

    await p.getByRole('link', { name: 'Hero with image', exact: true }).click();
    await p.waitForURL(/\/admin\/modules\/hero_image$/);
    await expect(p.getByRole('heading', { level: 1, name: 'Hero with image' })).toBeVisible();

    // Wait for live server-compiled module preview iframe to render
    const previewFrame = canvas(p, 'Hero with image preview');
    await expect(previewFrame.locator('h1')).toContainText('A plan for what comes next');
    await expect(p.getByText('On-brand', { exact: true })).toBeVisible();
    await expect(p.getByText('4 elements', { exact: true })).toBeVisible();

    // Capture crisp showcase screenshot of Visual Module Studio at 1440x900
    await clean(p, 'module studio initial 1440');
    await p.evaluate(() => window.scrollTo(0, 0));
    await p.waitForTimeout(250);
    await p.screenshot({ path: shot('module-studio.png') });

    // Toggle Mobile (375px) / Desktop (600px) and Dark mode preview
    const widthToggle = p.getByRole('group', { name: 'Preview width' });
    const mobileBtn = widthToggle.getByRole('button', { name: 'Mobile (375px)' });
    const desktopBtn = widthToggle.getByRole('button', { name: 'Desktop (600px)' });
    const darkBtn = p.getByRole('button', { name: 'Dark mode' });

    await mobileBtn.click();
    await expect(mobileBtn).toHaveAttribute('aria-pressed', 'true');
    await desktopBtn.click();
    await expect(desktopBtn).toHaveAttribute('aria-pressed', 'true');

    await darkBtn.click();
    await expect(darkBtn).toHaveAttribute('aria-pressed', 'true');
    await darkBtn.click();
    await expect(darkBtn).toHaveAttribute('aria-pressed', 'false');

    // Add a Callout card locally in Layout and exercise Up / Down / Duplicate controls
    await p.getByRole('button', { name: 'Add', exact: true }).click();
    await p.getByRole('menuitem', { name: 'Callout card', exact: true }).click();
    await expect(p.getByText('5 elements', { exact: true })).toBeVisible();
    await expect(p.getByText('On-brand', { exact: true })).toBeVisible();

    const moveUp = p.getByRole('button', { name: 'Move Callout card up' });
    const moveDown = p.getByRole('button', { name: 'Move Callout card down' });
    const dupBtn = p.getByRole('button', { name: 'Duplicate Callout card' });

    await expect(moveUp).toBeEnabled();
    await expect(moveDown).toBeDisabled();
    await moveUp.click();
    await expect(moveDown).toBeEnabled();
    await moveDown.click();
    await expect(moveDown).toBeDisabled();

    await dupBtn.click();
    await expect(p.getByText('6 elements', { exact: true })).toBeVisible();
    await expect(p.getByRole('button', { name: 'Callout card copy', exact: true })).toBeVisible();

    await clean(p, 'module studio edited 1440');
    await p.setViewportSize({ width: 390, height: 844 });
    await clean(p, 'module studio edited 390');
    await p.setViewportSize({ width: 1440, height: 900 });

    // Leave without saving so the shared seeded module remains untouched
    await p.goto('/admin/modules', { waitUntil: 'networkidle' });
    const mods = (await (await p.request.get('/api/v1/modules')).json()).data as {
      key: string;
      draft: unknown;
    }[];
    expect(mods.find((m) => m.key === 'hero_image')?.draft).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await p.close();
  }
});

test('3. live multi-user presence avatars and @mention comment threads', async ({ as }) => {
  const p1 = await as('marketer');
  const p2 = await as('lead');
  const errors: string[] = [];
  p1.on('pageerror', (e) => errors.push(e.message));
  p2.on('pageerror', (e) => errors.push(e.message));
  let draftId: string | null = null;

  try {
    draftId = await makeDraft(p1, 'V3 Presence & Mentions Draft', {
      subject: 'Co-authoring your quarterly update',
      preheader: 'Live presence and inline review notes in Galley v3.',
      utmCampaign: 'v3-presence-mentions',
    });

    await p1.setViewportSize({ width: 1440, height: 900 });
    await p2.setViewportSize({ width: 1440, height: 900 });

    await p1.goto(`/emails/${draftId}`, { waitUntil: 'networkidle' });
    await expect(canvas(p1).locator('h1')).toBeVisible();

    await p2.goto(`/emails/${draftId}`, { waitUntil: 'networkidle' });
    await expect(canvas(p2).locator('h1')).toBeVisible();

    // Both roles see each other's live presence avatar in the workspace header
    const p2SeesMarketer = p2.getByRole('group', { name: 'Also viewing' }).getByRole('button', { name: /Sam Whitlock/ });
    const p1SeesLead = p1.getByRole('group', { name: 'Also viewing' }).getByRole('button', { name: /Theo Marchetti/ });
    await expect(p2SeesMarketer).toBeVisible({ timeout: 15_000 });
    await expect(p1SeesLead).toBeVisible({ timeout: 15_000 });

    // Confirm workspace header stays strictly single-line with presence avatars visible
    const headerCheck = await p1.evaluate(() => {
      const topBar = document.querySelector<HTMLElement>('header[data-roof] > div');
      const h1 = document.querySelector<HTMLElement>('header[data-roof] h1');
      const presence = document.querySelector<HTMLElement>('header[data-roof] [aria-label="Also viewing"]');
      if (!topBar || !h1 || !presence) return { ok: false, barH: 999, h1Lines: 99, dy: 99 };
      const r = document.createRange();
      r.selectNodeContents(h1);
      const h1Lines = new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
      const h1Rect = h1.getBoundingClientRect();
      const presRect = presence.getBoundingClientRect();
      const dy = Math.abs(h1Rect.top + h1Rect.height / 2 - (presRect.top + presRect.height / 2));
      return { ok: true, barH: Math.round(topBar.getBoundingClientRect().height), h1Lines, dy };
    });
    expect(headerCheck.ok).toBe(true);
    expect(headerCheck.barH).toBeLessThanOrEqual(52);
    expect(headerCheck.h1Lines).toBe(1);
    expect(headerCheck.dy).toBeLessThanOrEqual(8);
    await clean(p1, 'presence header 1440');

    // Open /emails/:id/review and post an @mention note via autocomplete
    await p1.goto(`/emails/${draftId}/review`, { waitUntil: 'networkidle' });
    const noteBox = p1.getByLabel(/Add a note/);
    await expect(noteBox).toBeVisible();
    await noteBox.click();
    await p1.keyboard.type('Please check this opening @');

    const mentionMenu = p1.getByRole('region', { name: 'Mention a teammate' });
    await expect(mentionMenu).toBeVisible();
    await expect(mentionMenu.getByRole('button', { name: /Jordan Pryce/ })).toBeVisible();

    await p1.keyboard.type('Theo');
    const theoOption = mentionMenu.getByRole('button', { name: /Theo Marchetti/ });
    await expect(theoOption).toBeVisible();
    await theoOption.click();
    await expect(mentionMenu).toHaveCount(0);
    await expect(noteBox).toHaveValue('Please check this opening @"Theo Marchetti" ');
    // Wait for MentionField's requestAnimationFrame caret placement to finish before typing
    await p1.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    await p1.keyboard.type('for tone and compliance.');
    await p1.getByRole('button', { name: 'Add note' }).click();

    const renderedNote = p1.getByRole('listitem').filter({ hasText: 'for tone and compliance.' });
    await expect(renderedNote).toBeVisible();
    await expect(renderedNote.locator('span.font-semibold.text-act-dark', { hasText: '@"Theo Marchetti"' })).toBeVisible();
    await clean(p1, 'review @mention note');

    expect(errors).toEqual([]);
  } finally {
    await p2.close().catch(() => undefined);
    if (draftId) await archiveEmail(p1, draftId);
    await p1.close().catch(() => undefined);
  }
});

test('4. vendor captures, an approval record and an audit receipt that show when someone changed them', async ({ as }) => {
  test.setTimeout(120_000);
  const marketer = await as('marketer');
  const brand = await as('brand');
  const admin = await as('admin');
  const errors: string[] = [];
  for (const page of [marketer, brand, admin]) page.on('pageerror', (e) => errors.push(e.message));
  let draftId: string | null = null;

  try {
    await marketer.setViewportSize({ width: 1440, height: 900 });
    await brand.setViewportSize({ width: 1440, height: 900 });
    await admin.setViewportSize({ width: 1440, height: 900 });

    // A. Capture fresh showcase screenshot: docs/images/inbox-preview.png (read-only on seeded campaign)
    const yearEndId = await findEmailByName(marketer, 'Year-end planning review');
    await marketer.goto(`/emails/${yearEndId}`, { waitUntil: 'networkidle' });
    await expect(canvas(marketer).locator('h1')).toBeVisible();
    await marketer.getByRole('button', { name: 'Inbox preview' }).click();
    const inboxModal = marketer.getByRole('dialog', { name: 'Inbox preview' });
    await expect(inboxModal).toBeVisible();
    await expect(inboxModal.getByRole('heading', { name: 'Roughly how it looks in an inbox' })).toBeVisible();
    for (const client of INBOXES) await expect(inboxModal.getByText(client, { exact: true })).toBeVisible();
    await clean(marketer, 'inbox preview showcase');
    await marketer.screenshot({ path: shot('inbox-preview.png') });
    await marketer.keyboard.press('Escape');
    await expect(inboxModal).toHaveCount(0);

    // B. Capture fresh showcase screenshot: docs/images/banners.png
    await brand.goto('/signatures/banners', { waitUntil: 'networkidle' });
    await expect(brand.getByRole('heading', { level: 1, name: 'Banners' })).toBeVisible();
    await expect(brand.getByText('Year-end planning guide')).toBeVisible();
    await clean(brand, 'banners showcase');
    await brand.evaluate(() => window.scrollTo(0, 0));
    await brand.waitForTimeout(250);
    await brand.screenshot({ path: shot('banners.png') });

    // C. Real-device Litmus / Email on Acid captures on a fresh draft campaign's /checks
    draftId = await makeDraft(marketer, 'V3 Vendor Captures Draft', {
      subject: 'Your quarterly portfolio review is ready',
      preheader: 'Reserve a private 30-minute session with your advisory team.',
      utmCampaign: 'v3-vendor-captures',
    });
    await marketer.goto(`/emails/${draftId}/checks`, { waitUntil: 'networkidle' });
    const vendorPanel = marketer.locator('section').filter({
      has: marketer.getByRole('heading', { name: 'Real-device inbox captures' }),
    });
    await expect(vendorPanel).toBeVisible();

    const vendorOpts = await choices(vendorPanel.getByLabel('Render vendor'));
    expect(vendorOpts.some((o) => /Litmus/i.test(o))).toBe(true);
    expect(vendorOpts.some((o) => /Email on Acid/i.test(o))).toBe(true);

    await vendorPanel.getByRole('button', { name: 'Run real-device captures' }).click();
    await expect(vendorPanel.getByText('Done', { exact: true })).toBeVisible({ timeout: 20_000 });
    for (const client of ['gmail_web', 'outlook_365', 'apple_mail_16']) {
      await expect(vendorPanel.getByText(client, { exact: true })).toBeVisible();
    }
    await clean(marketer, 'checks real-device captures');

    await archiveEmail(marketer, draftId);
    draftId = null;

    // D. Nobody gets an approval record before everyone has signed. After that, a changed copy gives itself away.
    draftId = await makeDraft(marketer, 'V3 Record Campaign', {
      subject: 'Your quarterly portfolio review is ready',
      preheader: 'Reserve a private 30-minute session with your advisory team.',
      utmCampaign: 'v3-record',
    });
    const now = async () => (await (await marketer.request.get(`/api/v1/emails/${draftId}`)).json()).data as { save_version: number; content_hash: string; status: string };
    const send = (x: Page, path: string, data: object) => x.request.post(`/api/v1/emails/${draftId}${path}`, { headers: { origin: WEB }, data });
    expect((await send(marketer, '/review', { save_version: (await now()).save_version })).status()).toBe(200);
    expect((await marketer.request.get(`/api/v1/emails/${draftId}/evidence?format=zip`)).status()).toBe(409);
    for (const role of ['lead', 'reviewer', 'legal'] as const) {
      const signer = await as(role);
      expect((await send(signer, '/review/decision', { decision: 'approved', content_hash: (await now()).content_hash })).status(), role).toBe(200);
      await signer.close();
    }
    expect((await now()).status).toBe('approved');

    await marketer.goto(`/emails/${draftId}/release`, { waitUntil: 'networkidle' });
    await expect(marketer.getByRole('heading', { name: 'Signed, checked and ready to release' })).toBeVisible();
    const record = marketer.locator('section').filter({ has: marketer.getByRole('heading', { name: 'Approval record' }) });
    const [zip] = await Promise.all([marketer.waitForEvent('download'), record.getByRole('button', { name: 'Download record (ZIP)' }).click()]);
    const files = unzipSync(new Uint8Array(readFileSync(await zip.path())));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['evidence.json', 'as-reviewed/text-version.txt']));
    const check = (name: string, content: Record<string, Uint8Array>) => record.getByLabel('Check a record').setInputFiles({ name, mimeType: 'application/zip', buffer: Buffer.from(zipSync(content)) });
    await check('record.zip', files);
    await expect(record.getByRole('status')).toContainText('This workspace issued it on');
    await expect(record.getByRole('status')).toContainText('That approval still stands.');
    await expect(record.getByRole('status')).toContainText('files with it haven’t changed either.');
    await expect.poll(() => solid(marketer)).toEqual(['Deploy as a draft']);
    await record.evaluate((el) => {
      const roof = document.querySelector<HTMLElement>('header[data-roof]')?.offsetHeight ?? 96;
      window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - roof - 16), behavior: 'instant' });
    });
    await clean(marketer, 'approval record 1440');
    await marketer.screenshot({ path: shot('evidence-pack.png') });

    const text = 'as-reviewed/text-version.txt';
    await check('page-changed.zip', { ...files, [text]: strToU8(`${strFromU8(files[text]!)} One more line.`) });
    await expect(record.getByRole('alert')).toContainText(`Changed since: ${text}.`);
    const forged = strFromU8(files['evidence.json']!).replaceAll('Theo Marchetti', 'Someone Else');
    expect(forged).toContain('Someone Else');
    await check('name-changed.zip', { ...files, 'evidence.json': strToU8(forged) });
    await expect(record.getByRole('alert')).toBeVisible();
    await expect(record.getByText('This workspace issued it on')).toHaveCount(0);
    await clean(marketer, 'approval record refused');
    const pdf = await marketer.request.get(`/api/v1/emails/${draftId}/evidence?format=pdf`);
    expect([pdf.status(), pdf.headers()['content-type'], (await pdf.body()).subarray(0, 4).toString('ascii')]).toEqual([200, 'application/pdf', '%PDF']);
    await archiveEmail(marketer, draftId);
    draftId = null;

    // E. A receipt for the audit log proves itself later, and an edited one does not
    await admin.goto('/audit', { waitUntil: 'networkidle' });
    await expect(admin.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
    await expect.poll(() => solid(admin)).toEqual(['Verify log']);
    expect(await choices(admin.getByLabel('Show', { exact: true }))).toHaveLength(11);

    await admin.getByRole('button', { name: 'Signed receipt' }).click();
    const receipt = admin.locator('section').filter({ has: admin.getByRole('heading', { name: 'Signed receipt' }) });
    await expect(receipt.getByText('Log intact', { exact: true })).toBeVisible();
    const [file] = await Promise.all([admin.waitForEvent('download'), receipt.getByRole('button', { name: 'Download' }).click()]);
    const signed = JSON.parse(readFileSync(await file.path(), 'utf8')) as { entries: number; signature: string };
    expect(signed.signature).toMatch(/^[0-9a-f]{64}$/);
    const checkReceipt = (x: object) => admin.getByLabel('Check a receipt').setInputFiles({ name: 'receipt.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(x)) });
    await checkReceipt(signed);
    await expect(admin.getByText('The log still says everything it said then.')).toBeVisible();
    await clean(admin, 'audit receipt');
    await checkReceipt({ ...signed, entries: signed.entries + 1 });
    await expect(admin.getByText('The log still says everything it said then.')).toHaveCount(0);
    await expect(admin.getByRole('alert').filter({ hasText: /receipt/i })).toBeVisible();

    await admin.getByRole('button', { name: 'Check overdue reviews' }).click();
    await expect(admin.getByRole('status').filter({ hasText: /Checked \d+ open review/ })).toBeVisible();
    await expect.poll(() => solid(admin)).toEqual(['Verify log']);
    await clean(admin, 'audit receipt and overdue reviews');

    expect(errors).toEqual([]);
  } finally {
    if (draftId) await archiveEmail(marketer, draftId).catch(() => undefined);
    await marketer.close().catch(() => undefined);
    await brand.close().catch(() => undefined);
    await admin.close().catch(() => undefined);
  }
});

test('5. signature studio v3: headshot cropper, event badges, multi-alias Gmail and enterprise connectors', async ({ as }) => {
  const brand = await as('brand');
  const admin = await as('admin');
  const errors: string[] = [];
  brand.on('pageerror', (e) => errors.push(e.message));
  admin.on('pageerror', (e) => errors.push(e.message));
  let draftSigId: string | null = null;

  try {
    await brand.setViewportSize({ width: 1440, height: 900 });

    // A. /signatures/people: Gmail send-as aliases & circular headshot cropper modal
    await brand.goto('/signatures/people', { waitUntil: 'networkidle' });
    await brand.getByRole('list', { name: 'People' }).getByRole('button', { name: 'Amara Osei' }).click();
    const drawer = brand.getByRole('dialog', { name: 'Amara Osei' });
    await expect(drawer).toBeVisible();

    await drawer.getByRole('button', { name: 'Check Gmail aliases' }).click();
    const aliasesRegion = drawer.getByRole('region', { name: 'Gmail send-as aliases' });
    await expect(aliasesRegion).toBeVisible();
    await expect(aliasesRegion.getByText('amara.osei@acme.example', { exact: true })).toBeVisible();
    await expect(aliasesRegion.getByText('Primary', { exact: true })).toBeVisible();
    await expect(aliasesRegion.getByText('alias.amara.osei@acme.example', { exact: true })).toBeVisible();
    await expect(aliasesRegion.getByText('Verified alias', { exact: true })).toBeVisible();

    // Open PhotoCropModal using an in-memory PNG buffer, exercise zoom & nudge controls, then Escape without saving
    await drawer.getByLabel('Photo', { exact: true }).setInputFiles({
      name: 'amara-test-headshot.png',
      mimeType: 'image/png',
      buffer: TINY_PNG,
    });
    const cropModal = brand.getByRole('dialog', { name: 'Crop headshot' });
    await expect(cropModal).toBeVisible();
    await expect(cropModal.getByRole('img', { name: 'Circular headshot crop preview' })).toBeVisible();

    const zoomSlider = cropModal.getByLabel('Zoom');
    await expect(zoomSlider).toBeEnabled();
    await zoomSlider.fill('2');
    await expect(cropModal.getByText('2.00×')).toBeVisible();

    const posGroup = cropModal.getByRole('group', { name: 'Position photo' });
    for (const dir of ['Left', 'Right', 'Up', 'Down', 'Reset']) {
      const btn = posGroup.getByRole('button', { name: dir, exact: true });
      await expect(btn).toBeEnabled();
      await btn.click();
    }
    await expect(cropModal.getByText('1.00×')).toBeVisible();
    await clean(brand, 'photo crop modal');

    await brand.keyboard.press('Escape');
    await expect(cropModal).toHaveCount(0);
    await brand.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);

    // B. The other addresses people send from are left out until someone asks for them
    await brand.goto('/signatures/rollout', { waitUntil: 'networkidle' });
    await expect(brand.getByLabel('In Gmail, include the other addresses people send from')).not.toBeChecked();

    // C. Replies, colleagues, banners and badges, each saved as it is chosen
    const acme = ((await (await brand.request.get('/api/v1/signatures')).json()).data as { id: string; name: string; library_id: string }[]).find((x) => x.name === 'Acme signature')!;
    const made = await brand.request.post('/api/v1/emails', { headers: { origin: WEB }, data: { name: 'Replies and badges', library_id: acme.library_id, copy_of: acme.id } });
    expect(made.status()).toBe(201);
    draftSigId = ((await (await brand.request.get('/api/v1/signatures')).json()).data as { id: string; name: string }[]).find((x) => x.name === 'Replies and badges')!.id;
    await brand.goto(`/signatures/${draftSigId}`, { waitUntil: 'networkidle' });
    const page = canvas(brand, 'Signature preview'), panel = brand.locator('summary', { hasText: 'Replies, colleagues and banners' });
    await expect(page.getByText('Investing involves risk')).toBeVisible();
    await panel.click();

    // A short reply keeps the legal text unless someone takes it out, and the page says what that means.
    await saved(brand, () => choose(brand.getByLabel('Replies and forwards'), 'A short one'));
    await brand.getByRole('button', { name: 'See a reply' }).click();
    await expect(page.getByText('On Tuesday, a client wrote:')).toBeVisible();
    await expect(page.getByText('Investing involves risk')).toBeVisible();
    await expect(page.getByText('100 Harbor Street')).toHaveCount(0);
    await saved(brand, () => brand.getByLabel('Legal text', { exact: true }).click());
    await expect(brand.getByText('Replies will not carry your legal text.')).toBeVisible();
    await expect(page.getByText('Investing involves risk')).toHaveCount(0);
    await saved(brand, () => brand.getByLabel('Legal text', { exact: true }).click());
    await expect(page.getByText('Investing involves risk')).toBeVisible();

    // Leaving something out for colleagues starts with who they are.
    await expect(brand.getByLabel('Leave out legal text')).toHaveCount(0);
    await saved(brand, () => fillThenLeave(brand.getByLabel('Your company’s domains'), 'acme.example'));
    await saved(brand, () => brand.getByLabel('Leave out legal text').click());
    await brand.getByRole('button', { name: 'See it', exact: true }).click();
    await expect(page.getByText('100 Harbor Street')).toBeVisible();
    await expect(page.getByText('Investing involves risk')).toHaveCount(0);
    await saved(brand, () => choose(brand.getByLabel('Show running banners'), 'Above the legal text'));

    // A badge says what is wrong only once someone tries to save it.
    await brand.getByRole('button', { name: 'Add a badge' }).click();
    await brand.getByRole('button', { name: 'Save badges' }).click();
    await expect(brand.getByText('Give it a name.')).toBeVisible();
    const badge = brand.getByRole('group', { name: 'Badge 1' });
    await badge.getByRole('textbox', { name: 'Name' }).fill('Spring Forum');
    await brand.getByRole('group', { name: 'Spring Forum' }).getByLabel('Text', { exact: true }).fill('Meet me at the Spring Forum in Boston');
    await saved(brand, () => brand.getByRole('button', { name: 'Save badges' }).click());
    await clean(brand, 'reply and colleague settings');

    // Nothing here overwrote anything else.
    const kept = ((await (await brand.request.get(`/api/v1/emails/${draftSigId}`)).json()).data as { doc: { signatureMeta?: Record<string, unknown> } }).doc.signatureMeta!;
    expect(kept).toMatchObject({ replyLegal: true, bannerCampaignKey: 'any', internalRules: { internalDomains: ['acme.example'], hideDisclaimers: true }, eventBadges: [{ key: 'spring-forum', label: 'Spring Forum', text: 'Meet me at the Spring Forum in Boston' }] });
    expect(kept.compactModules).toHaveLength(1);

    await archiveEmail(brand, draftSigId);
    draftSigId = null;

    // D. /admin/settings as admin: enterprise connectors (Workday, Rippling, Okta Directory, Postmark)
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await admin.setViewportSize({ width, height });
      await admin.goto('/admin/settings', { waitUntil: 'networkidle' });
      await expect(admin.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();

      for (const name of ['Workday sandbox', 'Rippling sandbox', 'Okta Directory sandbox', 'Postmark sandbox']) {
        await expect(admin.getByRole('button', { name: `Edit ${name}`, exact: true })).toBeVisible();
      }

      // Single-row tidy layout: every Edit button aligns to one right edge and stays vertically centered in its row
      const edits = admin.getByRole('button', { name: /^Edit / });
      const alignment = await edits.evaluateAll((list) =>
        list.map((el) => {
          const r = el.getBoundingClientRect();
          const row = el.closest('li')!.getBoundingClientRect();
          return {
            right: Math.round(r.right),
            middle: Math.abs(r.top + r.height / 2 - (row.top + row.height / 2)) < 3,
          };
        }),
      );
      expect(new Set(alignment.map((x) => x.right)).size).toBe(1);
      expect(alignment.every((x) => x.middle)).toBe(true);

      await expect.poll(() => solid(admin)).toEqual(['Connect a platform']);
      await clean(admin, `admin settings enterprise connectors ${width}`);
    }

    expect(errors).toEqual([]);
  } finally {
    if (draftSigId) await archiveEmail(brand, draftSigId).catch(() => undefined);
    await brand.close().catch(() => undefined);
    await admin.close().catch(() => undefined);
  }
});
