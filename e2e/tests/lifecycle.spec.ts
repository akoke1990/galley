import type { Page } from '@playwright/test'; import { AxeBuilder } from '@axe-core/playwright'; import { SANDBOX, WEB } from '../env.js'; import { canvas, choices, choose, expect, fillLine, saved, test } from './kit.js';
test.describe.configure({ mode: 'serial' });
const name = 'Year-end client reviews'; let url = '', id = '', m: Page;
const section = (p: Page, n: string) => p.getByRole('complementary', { name: 'Sections' }).getByRole('listitem').getByRole('button', { name: new RegExp(`^${n}`) }).first();
const details = (p: Page) => p.getByRole('complementary', { name: 'Details' });

test('a. an admin changes a Brand Book rule and locks part of a module', async ({ as }) => {
  const p = await as('admin'); await p.goto('/admin/brand'); await choose(p.getByLabel('Brand Book', { exact: true }), 'Acme Wealth Management');
  const version = Number(/Version (\d+)\./.exec((await p.getByText(/^Version \d+\./).textContent()) ?? '')![1]);
  await p.getByRole('button', { name: 'Add term' }).click(); const row = p.getByRole('group', { name: /^Term \d+$/ }).last();
  await row.getByLabel('Term', { exact: true }).fill('once in a lifetime'); await row.getByLabel('Reason').fill('Creates false urgency.');
  await p.getByRole('button', { name: 'Save Brand Book' }).click(); await expect(p.getByText(`Version ${version + 1}.`)).toBeVisible();
  await p.goto('/admin/modules/cta_band'); await p.getByRole('button', { name: 'Heading', exact: true }).click(); await p.getByLabel('Lock. Nobody can change this in a campaign.').check();
  await p.getByRole('button', { name: 'Save draft' }).click(); await expect(p.getByText('Draft of version 2.')).toBeVisible();
  await p.getByRole('button', { name: 'Publish' }).click(); await p.getByLabel('Must update before they can be reviewed').check(); await p.getByRole('dialog').getByRole('button', { name: 'Publish' }).click(); await expect(p.getByText('Version 2 is live.')).toBeVisible();
});
test('b1. a marketer drafts from a brief, and the draft writer’s mistake is caught', async ({ as }) => {
  m = await as('marketer'); await m.goto('/new'); await choose(m.getByLabel('Library', { exact: true }), 'Wealth Management'); await choose(m.getByLabel('Template', { exact: true }), 'Client invitation');
  await m.getByLabel('Task ID').fill('WF-1001'); await m.getByRole('button', { name: 'Get brief' }).click(); await expect(m.getByLabel('Brief', { exact: true })).not.toHaveValue('');
  await m.getByLabel('Campaign name').fill(name); await m.getByRole('button', { name: 'Write draft' }).click();
  await expect(m.getByTestId('ai-caught')).toContainText('All of these were rewritten and now pass.'); await m.getByRole('link', { name: 'Open draft' }).click();
  await expect(m.getByRole('heading', { level: 1, name })).toBeVisible(); url = new URL(m.url()).pathname; id = url.split('/').pop()!;
});
test('b2. an off-palette color, a banned phrase and a locked heading are all refused in plain sight', async () => {
  await section(m, 'Hero with image').click(); await details(m).getByRole('button', { name: 'Button' }).click();
  const hex = m.getByLabel('Fill color: custom hex'); await hex.fill('#FF00FF');
  const r = await saved(m, () => m.getByRole('button', { name: 'Use' }).last().click()); expect(r.status()).toBe(403); expect((await r.json()).error.code).toBe("GUARDRAIL_VIOLATION");
  await expect(m.getByRole('alert').filter({ hasText: 'Not saved: this breaks a brand rule' })).toContainText('#FF00FF');
  await saved(m, () => m.getByRole('button', { name: 'Fill color: Cobalt' }).click()); await expect(m.getByText('Not saved: this breaks a brand rule')).toHaveCount(0);
  const label = m.getByLabel('Button text'), was = await label.inputValue(); await label.fill('Once in a lifetime'); await expect(m.getByText('“once in a lifetime” is not allowed. Creates false urgency.')).toBeVisible(); await label.press('Enter'); await expect(m.getByRole('alert').filter({ hasText: 'once in a lifetime' })).toBeVisible();
  // The refused words stay, and the header does not claim they are saved, until the person puts the old ones back.
  await expect(label).toHaveValue('Once in a lifetime'); await expect(m.getByRole('status').filter({ hasText: /^Not saved$/ })).toBeVisible(); await m.getByRole('button', { name: 'Put the saved text back' }).click(); await expect(label).toHaveValue(was);
  await section(m, 'Action band').click(); await details(m).getByRole('button', { name: /Heading/ }).click(); await expect(m.getByText('An admin locked this.')).toBeVisible(); await expect(m.getByRole('textbox', { name: 'Text', exact: true })).toHaveAttribute('contenteditable', 'false');
});
test('b3. three audiences get their own copy', async () => {
  await section(m, 'Hero with image').click(); await saved(m, () => m.getByRole('button', { name: 'Apply Segment Set' }).click());
  expect(await choices(m.getByLabel('Audience', { exact: true }))).toEqual(['High Net Worth', 'Mass Affluent', 'Standard']);
  for (const [who, head] of [['High Net Worth', 'A private review of your full plan'], ['Mass Affluent', 'Compare your savings with your goals']] as const) {
    await choose(m.getByLabel('Audience', { exact: true }), who); const h = canvas(m).locator('[data-g-mod]').filter({ has: m.frameLocator('iframe[title="Campaign preview"]').locator('h1') }).locator('[data-g-el]', { has: m.frameLocator('iframe[title="Campaign preview"]').locator('h1') });
    await h.dblclick(); await expect(h).toHaveAttribute('contenteditable', 'true'); await m.keyboard.press('ControlOrMeta+A'); await m.keyboard.type(head); await saved(m, () => m.keyboard.press('ControlOrMeta+Enter')); await expect(canvas(m).locator('h1')).toHaveText(head);
  }
  await m.goto(`${url}/audiences`); const v = m.getByTestId('variant'); await expect(v).toHaveCount(3);
  await expect(v.nth(0).frameLocator('iframe').locator('h1')).toHaveText('A private review of your full plan'); await expect(v.nth(1).frameLocator('iframe').locator('h1')).toHaveText('Compare your savings with your goals'); await expect(v.nth(2).frameLocator('iframe').locator('h1')).not.toHaveText(/private|Compare/);
});
test('c. “Click here” blocks review until it is fixed', async () => {
  await m.goto(url); await choose(m.getByLabel('Audience', { exact: true }), 'High Net Worth'); await section(m, 'Hero with image').click(); await details(m).getByRole('button', { name: 'Button' }).click(); await fillLine(m, m.getByLabel('Button text'), 'Click here');
  await m.getByRole('button', { name: 'Run checks' }).click(); const qa = m.getByTestId('qa'); await expect(qa).toContainText('to fix before review'); const vague = /click here. does not say/i, issue = qa.getByRole('button', { name: vague }); await expect(issue).toContainText('Only High Net Worth');
  await m.goto(`${url}/review`); await m.getByRole('button', { name: 'Request review' }).click(); await expect(m.locator('[aria-live] >> text=/fix|issue/i')).toBeVisible();
  await m.goto(url); await m.getByRole('button', { name: /^Checks/ }).click(); await m.getByTestId('qa').getByRole('button', { name: /click here. does not say/i }).click();
  await fillLine(m, m.getByLabel('Button text'), 'Arrange a private review'); await m.getByRole('button', { name: 'Settings' }).click(); await fillLine(m, m.getByLabel('utm_campaign'), 'year-end-review'); await m.getByRole('button', { name: 'Run checks' }).click(); await expect(m.getByTestId('qa')).toContainText('Ready for review');
});
test('d. every audience is proofed in one PDF and captured in several clients', async ({ ctx }) => {
  await m.goto(`${url}/checks`); await m.getByRole('button', { name: 'Create stacked PDF' }).click(); const link = m.getByRole('link', { name: 'Open stacked PDF' }); await expect(link).toBeVisible({ timeout: 40_000 });
  const pdf = await (await ctx('marketer')).request.get((await link.getAttribute('href'))!); expect(pdf.headers()['content-type']).toBe('application/pdf'); const body = await pdf.body(); expect(body.subarray(0, 5).toString()).toBe('%PDF-'); expect(body.length).toBeGreaterThan(50_000);
  await m.getByRole('button', { name: 'Run render test' }).click(); const shots = m.getByTestId('shots'); await expect(shots.getByRole('listitem')).toHaveCount(6, { timeout: 50_000 }); await expect(shots.getByText('Outlook classic (Windows)', { exact: true })).toBeVisible(); await expect(shots).toContainText(/simulat/i);
  const img = shots.getByRole('img').first(); await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(300);
});
test('e. reviewers pin a note and sign off in order, ending with Legal', async ({ as }) => {
  await m.goto(`${url}/review`); await m.getByRole('button', { name: 'Request review' }).click(); await expect(m.getByText('In review', { exact: true })).toBeVisible(); await expect(m.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  const legal = await as('legal'); await legal.goto(`${url}/review`); await expect(legal.getByText('Legal and compliance')).toBeVisible(); await expect(legal.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  const lead = await as('lead'); await lead.goto('/'); await expect(lead.getByRole('heading', { name: 'Waiting on you' })).toBeVisible(); await lead.getByRole('link', { name }).first().click();
  await canvas(lead, 'Proof').locator('h1').click(); await lead.getByLabel(/^Add a note on Hero with image/).fill('Strong opening. Keep this headline.'); await lead.getByRole('button', { name: 'Add note' }).click(); await expect(lead.getByRole('button', { name: 'Go to note 1' })).toBeVisible();
  await lead.getByRole('button', { name: 'Approve' }).click(); await expect(lead.getByText('Approved', { exact: true })).toHaveCount(1);
  const brand = await as('reviewer'); await brand.goto(`${url}/review`); await brand.getByRole('button', { name: 'Approve' }).click(); await expect(brand.getByText('Approved', { exact: true })).toHaveCount(2);
  await legal.reload(); await legal.getByLabel('Note', { exact: true }).fill('Disclosure is correct for all three audiences.'); await legal.getByRole('button', { name: 'Approve' }).click(); await expect(legal.getByText(/^Version \d+ is approved\./)).toBeVisible(); await expect(legal.getByText('Disclosure is correct for all three audiences.')).toBeVisible();
});
test('f. the approved version reaches the platform and the audit trail shows the whole story', async ({ as, ctx }) => {
  await m.goto(`${url}/release`); await choose(m.getByLabel('Platform'), 'Salesforce Marketing Cloud sandbox'); await m.getByRole('button', { name: 'Deploy as a draft' }).click(); await expect(m.getByText('Created', { exact: true })).toBeVisible(); await expect(m.getByText('Deployed', { exact: true })).toBeVisible();
  const state = JSON.stringify(await (await (await ctx('marketer')).request.get(`${SANDBOX}/_state/sfmc`)).json()); expect(state).toContain('A private review of your full plan'); expect(state).toContain('Compare your savings with your goals'); expect(state).toMatch(/%%\[ IF [^\]]*InvestableAssets[^\]]*THEN \]%%/);
  const admin = await as('admin'); await admin.goto(`${url}/history`); const log = admin.getByTestId('audit');
  for (const x of ['Created', 'Draft written by model', 'Edit refused', 'Edited', 'Checks run', 'Stacked PDF created', 'Render test run', 'Review requested', 'Note added', 'Approved', 'Deployed']) await expect(log.getByText(x, { exact: true }).first()).toBeVisible();
  await expect(log.getByText('Approved', { exact: true })).toHaveCount(3);
  await admin.goto('/audit'); await admin.getByRole('button', { name: 'Verify log' }).click(); await expect(admin.getByText(/^All \d+ entries are intact\./)).toBeVisible(); expect(id).toBeTruthy();
});
test('an approved landing page is saved on a website as a draft', async ({ as }) => {
  const p = await as('marketer'), page = ((await (await p.request.get('/api/v1/emails?q=Planning%20review%20request')).json()).data as { id: string; name: string }[]).find((e) => e.name === 'Planning review request page')!, read = async () => (await (await p.request.get(`/api/v1/emails/${page.id}`)).json()).data as { save_version: number; content_hash: string }, now = await read(), headers = { origin: WEB };
  await p.goto(`/emails/${page.id}/release`); await expect(p.getByRole('button', { name: 'Save as a draft page' })).toBeDisabled();
  expect((await p.request.post(`/api/v1/emails/${page.id}/review`, { headers, data: { save_version: now.save_version } })).status()).toBe(200);
  for (const r of ['lead', 'reviewer', 'legal'] as const) expect((await (await as(r)).request.post(`/api/v1/emails/${page.id}/review/decision`, { headers, data: { decision: 'approved', content_hash: now.content_hash } })).status()).toBe(200);
  await p.reload(); await expect(p.getByLabel('Website')).toBeVisible(); await p.getByRole('button', { name: 'Check the website' }).click(); await expect(p.getByText(/has everything this page needs/)).toBeVisible(); await p.getByRole('button', { name: 'Save as a draft page' }).click(); await expect(p.getByText('Created', { exact: true })).toBeVisible();
  const held = (await (await fetch(`${SANDBOX}/_state/wordpress`)).json()) as { items: { status: string; title: string }[] }; expect(held.items).toEqual([expect.objectContaining({ status: 'draft', title: 'Request a planning review' })]);
  for (const width of [1440, 1024, 390]) { await p.setViewportSize({ width, height: 900 }); const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).exclude('iframe').analyze(); expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]!.target}`)).toEqual([]); expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0); }
});
