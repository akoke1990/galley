import { AxeBuilder } from '@axe-core/playwright'; import type { Page } from '@playwright/test'; import { canvas, expect, saved, test } from './kit.js';
const clean = async (p: Page) => { await p.waitForTimeout(500); const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).exclude('iframe').analyze(); expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]!.target}`)).toEqual([]); expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0); };
const seeded = async (p: Page) => ((await (await p.request.get('/api/v1/signatures')).json()).data as { id: string; name: string }[]).find((s) => s.name === 'Acme signature')!.id;
const drawn = (p: Page) => canvas(p, 'Signature preview');

const screens: [string, string][] = [['', 'Signatures'], ['/people', 'People'], ['/assignment', 'Assignment'], ['/rollout', 'Rollout'], ['/ID', 'Acme signature'], ['/ID/faces', 'Acme signature'], ['/ID/checks', 'Acme signature'], ['/ID/review', 'Acme signature'], ['/ID/release', 'Acme signature'], ['/ID/history', 'Acme signature']];
for (const [path, title] of screens) test(`/signatures${path} is accessible, quiet and fits a phone`, async ({ as }) => {
  const p = await as('brand'), errors: string[] = []; p.on('pageerror', (e) => errors.push(e.message)); const to = `/signatures${path.replace('ID', await seeded(p))}`;
  await p.goto(to, { waitUntil: 'networkidle' }); await expect(p.getByRole('heading', { level: 1, name: title })).toBeVisible(); await clean(p);
  await p.setViewportSize({ width: 390, height: 844 }); await clean(p); await p.setViewportSize({ width: 1024, height: 800 }); await p.waitForTimeout(200); expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0); expect(errors).toEqual([]);
});

test('a design flips through real people, and an empty detail takes its line along', async ({ as }) => {
  const p = await as('marketer'); await p.goto(`/signatures/${await seeded(p)}`); const who = p.getByTestId('shown-for'); await expect(who).toContainText('Amara Osei'); await expect(drawn(p).getByText('+1 617 555 0131')).toBeVisible();
  await p.getByRole('button', { name: 'Next person' }).click(); await expect(who).toContainText('Felix Brandt'); await expect(drawn(p).getByText('Geldanlagen sind mit Risiken')).toBeVisible(); await expect(drawn(p).getByText('Amara Osei')).toHaveCount(0);
  // Leo has neither a phone nor a mobile number, so that line is gone, not blank.
  for (let i = 0; i < 6 && !(await who.textContent())!.includes('Leo Tan'); i++) { const was = await who.textContent(); await p.getByRole('button', { name: 'Next person' }).click(); await expect(who).not.toHaveText(was!); }
  await expect(drawn(p).getByText('Client Service Associate')).toBeVisible(); await expect(drawn(p).locator('a[href^="tel:"]')).toHaveCount(0);
});

test('a marketer designs a signature and sees the change on a person', async ({ as }) => {
  const p = await as('marketer'); await p.goto('/signatures'); await p.getByRole('button', { name: 'New signature' }).first().click(); const box = p.getByRole('dialog'); await box.getByRole('textbox', { name: 'Name' }).fill('Branch signature'); await clean(p); await box.getByRole('button', { name: /^(Create|Start)/ }).click(); await p.waitForURL(/\/signatures\/[0-9a-f]{20,}/);
  await expect(p.getByRole('heading', { level: 1, name: 'Branch signature' })).toBeVisible(); await expect(p.getByLabel('Subject line')).toHaveCount(0); await expect(p.getByLabel('Preheader')).toHaveCount(0);
  await p.getByRole('button', { name: 'Add a part' }).click(); await clean(p); await saved(p, () => p.getByRole('dialog', { name: 'Add a part' }).getByRole('button', { name: 'Add Campaign banner' }).click()); await p.getByRole('button', { name: /^Campaign banner/ }).first().click(); await p.getByRole('button', { name: /^Message/ }).click(); const text = p.getByRole('textbox', { name: 'Text', exact: true }); await text.click(); await p.keyboard.press('ControlOrMeta+A'); await p.keyboard.type('Ask me about our '); await p.getByRole('button', { name: 'Office', exact: true }).click(); await saved(p, () => p.getByRole('heading', { level: 1 }).click());
  await expect(drawn(p).getByText('Ask me about our Boston')).toBeVisible(); await clean(p);
});

test('people outside the signature team cannot see staff or roll out', async ({ as }) => {
  const m = await as('marketer'); await m.goto('/signatures'); await expect(m.getByRole('link', { name: 'Rollout' })).toHaveCount(0); expect((await m.request.get('/api/v1/people')).status()).toBe(403);
  const v = await as('viewer'); expect((await v.request.get(`/api/v1/signatures/${await seeded(m)}/people`)).status()).toBe(403);
});
