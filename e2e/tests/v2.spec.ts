import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AxeBuilder } from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { WEB } from '../env.js';
import { canvas, choose, expect, saved, test } from './kit.js';

const INBOXES = ['Gmail Desktop', 'Apple Mail iOS', 'Outlook Desktop'];

const SHOTS_DIR = fileURLToPath(new URL('../test-results/shots', import.meta.url));
const shot = (name: string) => {
  mkdirSync(SHOTS_DIR, { recursive: true });
  return join(SHOTS_DIR, name);
};

async function clean(p: Page, at: string) {
  await p.waitForTimeout(400);
  const r = await new AxeBuilder({ page: p })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .exclude('iframe')
    .analyze();
  expect(r.violations.map((v) => `${at}: ${v.id} (${v.nodes[0]?.target?.join(' ') ?? ''})`)).toEqual([]);
  expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${at}: horizontal overflow`).toBeLessThanOrEqual(0);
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
        return r.height >= 30 && r.width >= 44 && getComputedStyle(e).backgroundColor === green && getComputedStyle(e).visibility === 'visible';
      })
      .map((e) => e.innerText.trim());
  });

/** Creates a fresh draft campaign in Wealth Management without touching seeded campaigns. */
async function makeDraft(p: Page, name: string, opts?: { subject?: string; preheader?: string; utmCampaign?: string }) {
  const libs = (await (await p.request.get('/api/v1/libraries')).json()).data as { id: string; key: string }[];
  const wm = libs.find((l) => l.key === 'wealth_management')!;
  const lib = (await (await p.request.get(`/api/v1/libraries/${wm.id}`)).json()).data as { templates: { id: string; name: string }[] };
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

const seededSignature = async (p: Page) => {
  const rows = (await (await p.request.get('/api/v1/signatures')).json()).data as { id: string; name: string }[];
  return rows.find((s) => s.name === 'Acme signature')!.id;
};

test('1. a banner needs every signature before anyone sees it', async ({ as }) => {
  const p = await as('brand');
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto('/signatures/banners', { waitUntil: 'networkidle' });
  await expect(p.getByRole('heading', { level: 1, name: 'Banners' })).toBeVisible();
  const card = (page: Page) => page.getByRole('article', { name: 'Client summit' });

  // The library's own rules answer beside the field that broke them.
  await p.getByRole('button', { name: 'New banner' }).click();
  const form = p.getByRole('dialog', { name: 'New banner' });
  await form.getByLabel('Name', { exact: true }).fill('Client summit');
  await choose(form.getByLabel('Library'), 'Wealth Management');
  await form.getByLabel('Leads to').fill('https://elsewhere.example/summit');
  await form.getByRole('button', { name: 'Save as a draft' }).click();
  await expect(form.getByLabel('Leads to')).toHaveAttribute('aria-invalid', 'true');
  await form.getByLabel('Leads to').fill('https://www.acme.example/summit');
  await clean(p, 'new banner');
  await form.getByRole('button', { name: 'Save as a draft' }).click();
  await expect(form).toBeHidden();

  // It cannot be sent for approval half finished, and it says what is missing.
  await expect(card(p)).toContainText('it needs a picture from the gallery and a description of the picture');
  await expect(card(p).getByRole('button', { name: 'Ask for approval' })).toHaveCount(0);
  await card(p).getByRole('button', { name: 'Edit' }).click();
  const edit = p.getByRole('dialog', { name: 'Edit banner' });
  await edit.getByRole('button', { name: 'Choose a picture' }).click();
  await p.getByRole('dialog', { name: 'Choose an image' }).getByRole('listitem').first().getByRole('button').click();
  await edit.getByLabel('What the picture says').fill('Register for the client summit');
  await edit.getByLabel('Campaign tag, if any').fill('summit');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toBeHidden();

  const id = ((await (await p.request.get('/api/v1/signatures/banners')).json()).data as { id: string; name: string }[]).find((b) => b.name === 'Client summit')!.id;
  const picture = async () => (await (await p.request.get(`/api/b/${id}/image`)).body()).length;
  const blank = await picture();
  await card(p).getByRole('button', { name: 'Ask for approval' }).click();
  await expect(card(p)).toContainText('In review');
  for (const width of [1440, 390]) { await p.setViewportSize({ width, height: 900 }); await clean(p, `banners ${width}`); }

  // Each person signs from the page where they sign everything else. Nobody sees it before the last one does.
  for (const role of ['lead', 'reviewer', 'legal'] as const) {
    const who = await as(role);
    await who.goto('/reviews', { waitUntil: 'networkidle' });
    await expect(card(who)).toContainText('https://www.acme.example/summit');
    expect(await picture()).toBe(blank);
    if (role === 'lead') await clean(who, 'banner to approve');
    await card(who).getByRole('button', { name: 'Approve banner' }).click();
    await expect(who.getByText('You signed “Client summit”.')).toBeVisible();
    await who.close();
  }
  expect(await picture()).toBeGreaterThan(blank);
  const click = await p.request.get(`/api/b/${id}/click`, { maxRedirects: 0 });
  expect([click.status(), click.headers()['location']]).toEqual([302, 'https://www.acme.example/summit?utm_campaign=summit']);

  await p.setViewportSize({ width: 1440, height: 900 });
  await p.reload({ waitUntil: 'networkidle' });
  await expect(card(p)).toContainText('Running');
  await p.screenshot({ path: shot('banners.png') });
  await card(p).getByRole('button', { name: /^1 load, 1 click$/ }).click();
  const numbers = p.getByRole('dialog', { name: 'Client summit' });
  await expect(numbers).toContainText('A load is not a person.');
  await clean(p, 'banner numbers');
  await p.keyboard.press('Escape');

  // Changing it leaves the approved one running until the change is approved too.
  await card(p).getByRole('button', { name: 'Edit' }).click();
  await edit.getByLabel('Leads to').fill('https://www.acme.example/other');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(card(p)).toContainText('People still see the version approved');
  expect((await p.request.get(`/api/b/${id}/click`, { maxRedirects: 0 })).headers()['location']).toContain('/summit');

  await card(p).getByRole('button', { name: 'Pause' }).click();
  await expect(card(p)).toContainText('Paused');
  expect(await picture()).toBe(blank);
  await p.getByRole('button', { name: 'More for Client summit' }).click();
  await p.getByRole('menuitem', { name: 'Delete' }).click();
  await p.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(card(p)).toHaveCount(0);
  expect(errors).toEqual([]);
  await p.close();
});

test('2. signature studio v2: where a signature starts, coverage jump, preview modes, sync schedule, vCard/QR and mobile install wizard', async ({ as, browser }) => {
  const p = await as('admin');
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.setViewportSize({ width: 1440, height: 900 });

  // A signature starts from the library's own templates, or from one plain part where a library has nothing.
  const start = async (name: string, choose: (modal: Locator) => Promise<unknown>) => {
    await p.goto('/signatures', { waitUntil: 'networkidle' });
    await p.getByRole('button', { name: 'New signature' }).first().click();
    const modal = p.getByRole('dialog', { name: 'New signature' });
    await modal.getByLabel('Name', { exact: true }).fill(name);
    await choose(modal);
    await modal.getByRole('button', { name: 'Create signature' }).click();
    await p.waitForURL(/\/signatures\/[0-9a-f]{20,}/);
    await expect(p.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(canvas(p, 'Signature preview').getByText('Amara Osei').first()).toBeVisible();
    return new URL(p.url()).pathname.split('/')[2]!;
  };
  const made = [
    await start('V2 Short Signature', async (modal) => {
      await expect(modal.getByRole('radio')).toHaveCount(2);
      await modal.getByRole('radio', { name: /^Short signature/ }).check();
    }),
    await start('V2 Plain Signature', async (modal) => {
      await choose(modal.getByLabel('Library'), 'Retail Banking');
      await expect(modal.getByText('Galley will add one plain part to it')).toBeVisible();
    }),
  ];
  for (const id of made) expect((await p.request.patch(`/api/v1/emails/${id}`, { headers: { origin: WEB }, data: { archived: true } })).status()).toBe(200);

  // Read-only studio v2 checks on seeded Acme signature: coverage jump, edge presets, preview modes, compact/internal panel
  const acmeId = await seededSignature(p);
  await p.goto(`/signatures/${acmeId}`, { waitUntil: 'networkidle' });
  const who = p.getByTestId('shown-for');
  await expect(who).toContainText('Amara Osei');

  // Coverage jump: clicking Phone jumps to someone missing a phone (Leo Tan)
  await p.getByRole('button', { name: /^Phone\b/ }).click();
  await expect(who).toContainText('Leo Tan');

  await p.getByRole('group', { name: 'Try it with' }).getByRole('button', { name: 'The longest name' }).click();
  await expect(who).toContainText('Priyanka Raghunathan-Whitcombe');

  // A design that treats every message alike has nothing to show for colleagues. A reply then carries all of it.
  const modes = p.getByRole('group', { name: 'Show it as' }), page = canvas(p, 'Signature preview');
  await expect(modes.getByRole('button')).toHaveText(['New message', 'Reply', 'On dark', 'Plain text']);
  await modes.getByRole('button', { name: 'Reply' }).click();
  await expect(page.getByText('On Tuesday, a client wrote:')).toBeVisible();
  await expect(page.getByText('Capital at risk.')).toBeVisible();
  await modes.getByRole('button', { name: 'Plain text' }).click();
  await expect(page.locator('pre')).toContainText('Priyanka Raghunathan-Whitcombe');
  await p.getByRole('button', { name: 'Back to editing' }).click();
  await expect(modes.getByRole('button', { name: 'New message' })).toHaveAttribute('aria-pressed', 'true');

  // The schedule keeps its buttons quiet beside the rollout's own.
  await p.goto('/signatures/rollout', { waitUntil: 'networkidle' });
  await expect(p.getByRole('heading', { name: 'Keep it up to date' })).toBeVisible();
  await p.getByRole('button', { name: 'Compare now' }).click();
  await expect(p.getByText(/from your people systems\.|The lists match\./)).toBeVisible();
  await expect.poll(async () => (await solid(p)).length).toBe(1);
  await clean(p, 'rollout schedule');

  // /signatures/people employee drawer: Download vCard & Show QR code + live API verification
  await p.goto('/signatures/people', { waitUntil: 'networkidle' });
  await p.getByRole('list', { name: 'People' }).getByRole('button', { name: 'Amara Osei' }).click();
  const drawer = p.getByRole('dialog', { name: 'Amara Osei' });
  await expect(drawer.getByRole('button', { name: 'Download vCard (.vcf)' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Show QR code' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Show QR code' }).click();
  await expect(drawer.getByRole('region', { name: 'Contact QR code' })).toBeVisible();
  await expect(drawer.getByRole('img', { name: /Scannable contact QR code for Amara Osei/ })).toBeVisible();
  await p.keyboard.press('Escape');

  const peopleResp = await p.request.get('/api/v1/people?q=Amara');
  expect(peopleResp.status()).toBe(200);
  const amara = ((await peopleResp.json()).data as { id: string; email: string }[])[0]!;
  const vcardResp = await p.request.get(`/api/v1/people/${amara.id}/vcard`);
  expect(vcardResp.status()).toBe(200);
  expect(await vcardResp.text()).toContain('BEGIN:VCARD');
  const qrResp = await p.request.get(`/api/v1/people/${amara.id}/qr`);
  expect(qrResp.status()).toBe(200);
  expect(await qrResp.text()).toContain('<svg');

  // /my-signature: 4 install guide tabs + vCard & QR actions on a phone viewport
  // In the parallel [app] project, Acme signature is approved but not yet rolled out (admin.spec.ts owns rollout),
  // so fetch Amara's real compiled approved signature via copyFor and supply it only if /v1/my-signature has no release yet.
  const copySigResp = await p.request.post(`/api/v1/people/${amara.id}/signature`, { headers: { origin: WEB } });
  expect(copySigResp.status()).toBe(200);
  const compiledSig = (await copySigResp.json()).data as { html: string; text: string; missing: string[] };

  const linkResp = await p.request.post('/api/v1/people/links', {
    headers: { origin: WEB },
    data: { ids: [amara.id] },
  });
  expect(linkResp.status()).toBe(200);
  const personalUrl = ((await linkResp.json()).data as { url: string }[])[0]!.url;

  const myCtx = await browser.newContext({ baseURL: WEB, viewport: { width: 390, height: 844 } });
  const myPage = await myCtx.newPage();
  myPage.on('pageerror', (e) => errors.push(e.message));
  await myPage.route('**/api/v1/my-signature', async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as { data?: { signature: unknown } };
    if (json.data && !json.data.signature) json.data.signature = compiledSig;
    await route.fulfill({ response: res, json });
  });
  await myPage.goto(personalUrl, { waitUntil: 'networkidle' });
  await expect(myPage.getByRole('heading', { level: 1, name: /Amara, here is your email signature/ })).toBeVisible();
  await expect(myPage.getByRole('button', { name: 'Download vCard (.vcf)' })).toBeVisible();
  await myPage.getByRole('button', { name: 'Show contact QR' }).click();
  await expect(myPage.getByRole('img', { name: /Contact QR code for Amara Osei/ })).toBeVisible();

  const mailTabs = myPage.getByRole('group', { name: 'Mail program' });
  for (const [tab, heading] of [
    ['Gmail', 'Gmail'],
    ['Outlook', 'Outlook'],
    ['Apple Mail', 'Apple Mail (Mac)'],
    ['iOS Mail', 'iOS Mail (iPhone/iPad)'],
  ] as const) {
    await mailTabs.getByRole('button', { name: tab, exact: true }).click();
    await expect(myPage.locator('p', { hasText: heading }).filter({ hasText: new RegExp(`^${heading.replace(/[()]/g, '\\$&')}$`) })).toBeVisible();
  }
  await clean(myPage, 'my-signature 390');
  await myCtx.close();

  expect(errors).toEqual([]);
  await p.close();
});

test('3. email workspace v2: inbox preview, inline link popover, checks power panels, A/B tests and AI localization', async ({ as }) => {
  test.setTimeout(120_000);
  const p = await as('marketer');
  const errors: string[] = [];
  const dialogs: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => {
    dialogs.push(`${d.type()}: ${d.message()}`);
    void d.dismiss();
  });

  const id = await makeDraft(p, 'V2 Workspace Campaign', {
    subject: 'Your quarterly wealth planning review is ready to schedule',
    preheader: 'Reserve a private 30-minute session with your advisory team before month end.',
    utmCampaign: 'v2-workspace-e2e',
  });

  await p.setViewportSize({ width: 1440, height: 900 });
  await p.goto(`/emails/${id}`, { waitUntil: 'networkidle' });
  await expect(canvas(p).locator('h1')).toBeVisible();

  // Inbox envelope preview modal
  await p.getByRole('button', { name: 'Inbox preview' }).click();
  const inboxModal = p.getByRole('dialog', { name: 'Inbox preview' });
  await expect(inboxModal).toBeVisible();
  await expect(inboxModal.getByRole('heading', { name: 'Roughly how it looks in an inbox' })).toBeVisible();
  for (const client of INBOXES) await expect(inboxModal.getByText(client, { exact: true })).toBeVisible();
  await clean(p, 'inbox-preview modal');
  await p.screenshot({ path: shot('inbox-preview.png') });
  await p.keyboard.press('Escape');
  await expect(inboxModal).toHaveCount(0);

  // Select a text block & exercise the inline Link Popover (NO window.prompt!)
  await canvas(p).locator('[data-g-mod]').nth(2).locator('[data-g-el]').first().click();
  const editor = p.getByRole('textbox', { name: 'Text', exact: true });
  await expect(editor).toBeVisible();
  await editor.click();
  await p.keyboard.press('ControlOrMeta+End');
  await p.keyboard.type(' Read our ');
  await p.getByRole('button', { name: 'Add link' }).click();
  expect(dialogs).toEqual([]);

  const linkPopover = p.getByRole('region', { name: 'Link settings' });
  await expect(linkPopover).toBeVisible();
  await linkPopover.getByLabel('Link URL').fill('https://www.acme.example/planning');
  await linkPopover.getByRole('button', { name: 'Apply' }).click();
  expect(dialogs).toEqual([]);
  await expect(editor.locator('a[href="https://www.acme.example/planning"]')).toBeVisible();
  await saved(p, () => p.getByRole('heading', { level: 1 }).click());
  await clean(p, 'rich editor inline link popover');

  // Checks v2 power panels
  await p.goto(`/emails/${id}/checks`, { waitUntil: 'networkidle' });
  await expect(p.getByRole('heading', { name: 'Text version' })).toBeVisible();
  await expect(p.getByRole('heading', { name: 'Send test email' })).toBeVisible();
  await expect(p.getByRole('heading', { name: 'Links and pictures' })).toBeVisible();
  await expect(p.getByRole('heading', { name: 'Visual QA' })).toBeVisible();
  await p.screenshot({ path: shot('checks-v2.png'), fullPage: true });

  // Text version
  await p.getByRole('button', { name: 'Read or edit' }).click();
  await expect(p.getByText('Written by Galley')).toBeVisible();
  const plainBody = p.getByRole('textbox', { name: 'Text', exact: true });
  await expect(plainBody).toBeVisible();
  await expect(plainBody).not.toHaveValue('');

  // Send test email modal (sandbox SMTP)
  await p.getByRole('button', { name: 'Send test email' }).click();
  const sendModal = p.getByRole('dialog', { name: 'Send test email' });
  await expect(sendModal).toBeVisible();
  await sendModal.getByLabel('Recipients').fill('proof@acme.example');
  await sendModal.getByRole('button', { name: 'Send test', exact: true }).click();
  await expect(sendModal).toBeHidden();
  await expect(p.getByText('No real email went out', { exact: true })).toBeVisible();
  await expect(p.getByText(/proof@acme\.example/)).toBeVisible();

  // Nothing can answer at a .example address, so no link to one may be called working.
  await p.getByRole('button', { name: 'Check links' }).click();
  await expect(p.getByRole('button', { name: 'Check again' })).toBeVisible({ timeout: 25_000 });
  await expect(p.getByText(/\d+ opened, \d+ broken, \d+ not checked\./)).toBeVisible();
  const planning = p.getByRole('listitem').filter({ hasText: 'https://www.acme.example/planning?' });
  await expect(planning).toContainText(/Broken|Not checked/);
  await expect(planning).not.toContainText('Opened');

  // The same for the sender's records
  await p.getByLabel('Sending domain').fill('acme.example');
  await p.getByRole('button', { name: 'Look up records' }).click();
  await expect(p.getByText('Which servers may send')).toBeVisible({ timeout: 25_000 });
  await expect(p.getByText('Found', { exact: true })).toHaveCount(0);

  // Vision visual QA (advisory)
  await p.getByRole('button', { name: 'Run visual QA' }).click();
  await expect(p.getByText('Visual score')).toBeVisible({ timeout: 60_000 });
  await expect(p.getByText('Advisory only', { exact: true })).toBeVisible();
  await clean(p, 'checks v2 panels');

  // A/B tests on /emails/:id/audiences
  await p.goto(`/emails/${id}/audiences`, { waitUntil: 'networkidle' });
  await expect(p.getByRole('heading', { name: 'A/B tests' })).toBeVisible();
  await p.getByRole('button', { name: 'New test' }).click();
  const make = p.getByRole('dialog', { name: 'New A/B test' });
  await make.getByLabel('People you can send to, in all').fill('40');
  await expect(make.getByText('too few to learn anything')).toBeVisible();
  await make.getByLabel('People you can send to, in all').fill('30000');
  await expect(make.getByText(/About 13,500 people in each version can show a change from 3.0% to 3.6% or more/)).toBeVisible();
  await make.getByRole('button', { name: 'Write ideas with AI' }).click();
  await expect(make.getByLabel('Version D')).toBeVisible({ timeout: 25_000 });
  await make.getByRole('button', { name: 'Remove version D' }).click();
  await make.getByRole('button', { name: 'Remove version C' }).click();
  await clean(p, 'new ab test');
  await make.getByRole('button', { name: 'Save the test' }).click();
  await expect(make).toBeHidden();
  const split = p.getByRole('article', { name: 'Subject line test' });
  await expect(split.getByText('No results yet.')).toBeVisible();

  // Numbers come from the platform, and a person picks the winner.
  await split.getByRole('button', { name: 'Get results' }).click();
  const get = p.getByRole('dialog', { name: 'Get results' });
  await get.getByLabel(/^Control:/).fill('practice-a');
  await get.getByLabel(/^Version B:/).fill('practice-b');
  await get.getByRole('button', { name: 'Get results' }).click();
  await expect(split.getByText('Version B got more clicks: 3.8% against 3.0% for Control.')).toBeVisible();
  await clean(p, 'audiences ab tests');
  await split.getByRole('group', { name: 'Choose the winner' }).getByRole('button', { name: 'Version B' }).click();
  await expect(split.getByText('Version B was chosen.')).toBeVisible();
  await split.getByRole('button', { name: 'Put Version B in the email' }).click();
  await expect(p.getByText('It needs approval again.')).toBeVisible();

  // The original offers no AI translation. It makes a linked translation, and AI writes into that.
  await p.goto(`/emails/${id}/translations`, { waitUntil: 'networkidle' });
  await expect(p.getByRole('heading', { name: 'Add languages' })).toBeVisible();
  await expect(p.getByRole('heading', { name: 'Translate with AI' })).toHaveCount(0);
  await p.getByLabel('German (Germany)').check();
  await p.getByRole('button', { name: 'Create translation' }).click();
  await p.getByRole('link', { name: 'German (Germany)' }).click();
  await p.getByRole('button', { name: 'Suggest translations' }).click();
  await expect(p.getByRole('heading', { name: /suggested translations$/ })).toBeVisible({ timeout: 25_000 });
  await clean(p, 'translation with suggestions');
  await p.getByRole('button', { name: /^Save \d+ translations?$/ }).click();
  await expect(p.getByText(/translations? saved\./)).toBeVisible();
  const german = new URL(p.url()).pathname.split('/')[2]!;
  await p.request.patch(`/api/v1/emails/${german}`, { headers: { origin: WEB }, data: { archived: true } });

  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
  await p.close();
});

test('4. zero-login external guest review link renders proof cleanly and accepts comments', async ({ as, browser }) => {
  const p = await as('marketer');
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));

  const id = await makeDraft(p, 'V2 Guest Review Campaign', {
    subject: 'External counsel review proof',
    preheader: 'Please review the updated disclosure wording.',
    utmCampaign: 'v2-guest-review',
  });

  // Run QA and request review
  const qaResp = await p.request.post(`/api/v1/emails/${id}/qa`, { headers: { origin: WEB } });
  expect(qaResp.status()).toBe(200);
  expect((await qaResp.json()).data.passed).toBe(true);

  await p.goto(`/emails/${id}/review`, { waitUntil: 'networkidle' });
  await p.getByRole('button', { name: 'Request review' }).click();
  await expect(p.getByText(/Version \d+ is in review\./)).toBeVisible();

  // The marketer can share it for notes, but has no signature to pass on.
  await p.locator('summary', { hasText: 'Guest links' }).click();
  await p.getByLabel('Their name').fill('Jordan Counsel');
  await p.getByLabel('Their email').fill('jordan@outside-counsel.example');
  await expect(p.getByRole('radio', { name: 'Leave notes' })).toBeChecked();
  await expect(p.getByRole('radio', { name: /for you/ })).toHaveCount(0);
  await p.getByRole('button', { name: 'Create link' }).click();
  const guestUrl = await p.getByRole('textbox', { name: 'Link for Jordan Counsel' }).inputValue();
  expect(guestUrl).toContain('/review-guest/');
  await clean(p, 'guest links');

  // Open in a brand-new unauthenticated browser context (no session cookies)
  const guestCtx = await browser.newContext({ baseURL: WEB, viewport: { width: 1440, height: 900 } });
  const gp = await guestCtx.newPage();
  gp.on('pageerror', (e) => errors.push(e.message));
  await gp.goto(guestUrl, { waitUntil: 'networkidle' });

  await expect(gp.getByRole('heading', { level: 1, name: 'V2 Guest Review Campaign' })).toBeVisible();
  await expect(gp.getByText('You are not asked to sign anything.')).toBeVisible();
  await expect(canvas(gp, 'Proof').locator('h1')).toBeVisible();
  await clean(gp, 'guest review 1440');

  await gp.setViewportSize({ width: 390, height: 844 });
  await clean(gp, 'guest review 390');
  await gp.setViewportSize({ width: 1440, height: 900 });

  // Post a note and see it come back as the guest's own; the team sees who wrote it
  await gp.getByLabel('Add a note').fill('Disclosure language looks accurate from outside counsel.');
  await gp.getByRole('button', { name: 'Send note' }).click();
  await expect(gp.getByText('You on the whole email')).toBeVisible();
  await expect(gp.getByRole('listitem').filter({ hasText: 'Disclosure language looks accurate from outside counsel.' })).toBeVisible();
  await p.reload();
  await expect(p.getByText('Jordan Counsel (External)')).toBeVisible();
  await guestCtx.close();

  // Archive the temporary campaign so shared review queues stay spotless for downstream suites
  await p.request.patch(`/api/v1/emails/${id}`, { headers: { origin: WEB }, data: { archived: true } });

  expect(errors).toEqual([]);
  await p.close();
});

test('5. admin superpowers: brand dark mode & bootstrap, MJML import & impact check, notifications & connection verify', async ({ as }) => {
  const p = await as('admin');
  const errors: string[] = [];
  const a11yErrors: string[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.setViewportSize({ width: 1440, height: 900 });

  const audit = async (at: string) => {
    await p.waitForTimeout(400);
    const r = await new AxeBuilder({ page: p })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
      .exclude('iframe')
      .analyze();
    for (const v of r.violations) a11yErrors.push(`${at}: ${v.id} (${v.nodes[0]?.target?.join(' ') ?? ''})`);
    expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${at}: horizontal overflow`).toBeLessThanOrEqual(0);
  };

  // /admin/brand: dark mode and layout, and a Brand Book suggested from a website
  await p.goto('/admin/brand', { waitUntil: 'networkidle' });
  await expect(p.getByRole('heading', { name: 'Dark mode & layout' })).toBeVisible();
  await expect(p.getByLabel('Email layout width (px)')).toBeVisible();
  await expect(p.getByRole('heading', { name: 'Dark-mode colors' })).toBeVisible();

  await p.getByRole('button', { name: 'Use website or emails' }).click();
  const bootModal = p.getByRole('dialog', { name: 'Start from your website or emails' });
  await expect(bootModal).toBeVisible();
  await bootModal.getByLabel('Brand name (optional)').fill('Northstar Wealth');
  await bootModal.getByLabel('Website URL (optional)').fill('https://northstar.example');
  await bootModal.getByLabel('Or paste website HTML (optional)').fill(
    '<!doctype html><html><head><title>Northstar Wealth</title><style>body{background:#F8FAFC;color:#0F172A;font-family:Inter,Arial,sans-serif}h1{font-family:Georgia,serif;color:#0B3D2E}.cta{background:#127C56;color:#FFFFFF}</style></head><body><header><img src="https://northstar.example/logo.png" alt="Northstar Wealth" width="160" height="36"></header><main><h1>Private Wealth Guidance</h1><p>Disciplined long-term portfolio management for families and endowments.</p><a class="cta" href="https://northstar.example/schedule">Schedule a consultation</a></main><footer><p>Investing involves risk, including possible loss of principal. Northstar Wealth Advisors LLC.</p></footer></body></html>',
  );
  await bootModal.getByRole('button', { name: 'Suggest a Brand Book' }).click();

  const previewModal = p.getByRole('dialog', { name: 'Preview · Northstar Wealth' });
  await expect(previewModal).toBeVisible({ timeout: 25_000 });
  await expect(previewModal.getByRole('heading', { name: 'Palette' })).toBeVisible();
  await expect(previewModal.getByRole('heading', { name: 'Dark mode colors' })).toBeVisible();
  await expect(previewModal.getByRole('heading', { name: 'Starter modules (5)' })).toBeVisible();
  await p.screenshot({ path: shot('brand-bootstrap.png') });
  await audit('brand bootstrap preview');
  await p.keyboard.press('Escape');
  await expect(previewModal).toHaveCount(0);

  // /admin/modules: Import HTML / MJML preview + Impact blast radius modal
  await p.goto('/admin/modules', { waitUntil: 'networkidle' });
  await p.getByRole('button', { name: 'Import HTML / MJML' }).click();
  const importModal = p.getByRole('dialog', { name: 'Import HTML or MJML module' });
  await expect(importModal).toBeVisible();
  await importModal.getByLabel('Module name').fill('V2 MJML Promo');
  await importModal.getByLabel('Markup').fill(
    '<mj-section background-color="#F8FAFC" padding="24px"><mj-column><mj-text font-size="22px" color="#0F172A">Quarterly portfolio briefing</mj-text><mj-button background-color="#0B3D2E" color="#FFFFFF" href="https://www.acme.example/briefing">Read the briefing</mj-button></mj-column></mj-section>',
  );
  await importModal.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(importModal.getByRole('heading', { name: 'What Galley found' })).toBeVisible();
  await expect(importModal.getByRole('listitem').filter({ hasText: 'Quarterly portfolio briefing' })).toBeVisible();
  await expect(importModal.getByRole('listitem').filter({ hasText: 'Read the briefing' })).toBeVisible();
  await audit('modules import preview');
  await importModal.getByRole('button', { name: 'Cancel' }).click();
  await expect(importModal).toHaveCount(0);

  await p.getByRole('button', { name: 'Impact check' }).click();
  const impact = p.getByRole('dialog', { name: 'Impact check' });
  await expect(impact.getByText(/^Galley compared \d+ campaigns/)).toBeVisible();
  await audit('modules impact check');
  await choose(impact.getByLabel('Look for'), 'Hero with image');
  await expect(impact.getByText(/Hero with image is in (no|\d+) campaign/)).toBeVisible();
  await p.keyboard.press('Escape');
  await expect(impact).toHaveCount(0);

  // /admin/settings: Slack & Teams notifications + Connection Verify handshake
  await p.goto('/admin/settings', { waitUntil: 'networkidle' });
  await expect(p.getByRole('heading', { name: 'Slack & Teams notifications' })).toBeVisible();
  await expect(p.getByRole('button', { name: 'Add channel' })).toBeVisible();
  await p.getByRole('button', { name: 'Edit Braze sandbox' }).click();
  const editModal = p.getByRole('dialog', { name: 'Braze sandbox' });
  await expect(editModal).toBeVisible();
  await editModal.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(editModal.getByRole('status')).toContainText('Connection verified');
  await expect(editModal.getByRole('status')).toContainText('Saving one wasn’t tried. Galley’s own practice server answered, not the real platform.');
  await audit('settings verify modal');
  await p.keyboard.press('Escape');
  await expect(editModal).toHaveCount(0);

  expect(a11yErrors).toEqual([]);
  expect(errors).toEqual([]);
  await p.close();
});
