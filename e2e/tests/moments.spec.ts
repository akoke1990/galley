import type { Page } from '@playwright/test'; import { AxeBuilder } from '@axe-core/playwright'; import { WEB } from '../env.js'; import { canvas, expect, saved, test } from './kit.js';
async function make(p: Page, name: string) { const o = { headers: { origin: WEB } }, libs = (await (await p.request.get('/api/v1/libraries')).json()).data, lib = (await (await p.request.get(`/api/v1/libraries/${libs.find((l: { key: string }) => l.key === 'wealth_management').id}`)).json()).data; const r = await p.request.post('/api/v1/emails', { ...o, data: { name, template_id: lib.templates.find((t: { name: string }) => t.name === 'Client invitation').id } }); expect(r.status()).toBe(201); return (await r.json()).data.email.id as string; }
async function axe(p: Page, state: string) { await p.waitForTimeout(700); const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).exclude('iframe').analyze(); expect([state, r.violations.map((v) => `${v.id}: ${v.nodes[0]!.target}`)]).toEqual([state, []]); }
const seeded = async (p: Page) => ((await (await p.request.get('/api/v1/emails?page_size=50')).json()).data as { id: string; name: string }[]).find((e) => e.name === 'Year-end planning review')!.id;
test('a refused line leaves the page, and one press at that spot writes in the allowed words', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Fix in place'); await p.goto(`/emails/${id}`); const h = canvas(p).locator('h1'), was = await h.textContent();
  await h.dblclick(); await p.keyboard.press('ControlOrMeta+A'); await p.keyboard.type('Guaranteed returns before year end'); await p.keyboard.press('ControlOrMeta+Enter');
  const alert = p.getByRole('alert').filter({ hasText: 'Not saved: this breaks a brand rule' }); await expect(alert).toBeVisible(); await expect(h).toHaveText(was!);
  await saved(p, () => p.getByRole('button', { name: 'Fix with long-term planning' }).click()); await expect(h).toHaveText('Long-term planning before year end'); await expect(alert).toHaveCount(0);
  await p.getByRole('button', { name: 'Undo' }).click(); await expect(h).toHaveText(was!);
});
test('a color outside the Brand Book fans out the ones inside it', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Fan'); await p.goto(`/emails/${id}`); await p.getByRole('complementary', { name: 'Sections' }).getByRole('button', { name: /^Hero with image/ }).first().click(); await p.getByRole('complementary', { name: 'Details' }).getByRole('button', { name: /Button/ }).first().click();
  await p.getByLabel('Fill color: custom hex').fill('#FF00FF'); await p.getByRole('button', { name: 'Use', exact: true }).last().click(); const fan = p.getByRole('group', { name: 'Allowed here' }); await expect(fan.getByRole('button')).toHaveCount(3); await expect(fan).toBeInViewport();
  await saved(p, () => fan.getByRole('button', { name: 'Fix with Coral' }).click()); await expect(fan).toHaveCount(0); expect(JSON.stringify((await (await p.request.get(`/api/v1/emails/${id}`)).json()).data.doc)).toMatch(/"background":"#FF7A59"/i);
});
test('the palette reaches campaigns, sections and actions, and offers only what a role may do', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Palette test'); await p.goto(`/emails/${id}`); await expect(canvas(p).locator('h1')).toBeVisible(); const find = p.getByRole('combobox', { name: 'Go to a campaign, section or action' });
  await p.keyboard.press('ControlOrMeta+K'); await find.fill('action band'); await expect(p.getByRole('option', { name: 'Action band', exact: true })).toHaveAttribute('aria-selected', 'true'); await p.keyboard.press('Enter'); await expect(find).toHaveCount(0); await expect(p.getByRole('complementary', { name: 'Details' }).getByRole('heading', { name: 'Action band' })).toBeVisible();
  await canvas(p).locator('h1').click(); await p.keyboard.press('ControlOrMeta+K'); await find.fill('year-end planning review'); await p.getByRole('option', { name: /^Year-end planning review/ }).first().click(); await expect(p.getByRole('heading', { level: 1, name: 'Year-end planning review' })).toBeVisible();
  const v = await as('viewer'); await v.goto('/'); await expect(v.getByRole('heading', { name: 'Campaigns' })).toBeVisible(); await v.getByRole('button', { name: 'Go to' }).click(); await expect(v.getByRole('option', { name: 'Reviews', exact: true })).toBeVisible(); await v.getByRole('combobox', { name: 'Go to a campaign, section or action' }).fill('new campaign'); await expect(v.getByRole('option', { name: 'New campaign', exact: true })).toHaveCount(0); await v.getByRole('combobox', { name: 'Go to a campaign, section or action' }).fill('brand books'); await expect(v.getByRole('listbox', { name: 'Results' }).getByRole('option')).toHaveCount(0);
});
test('flipping through audiences changes only the parts written for them', async ({ as }) => {
  const p = await as('marketer'); await p.goto(`/emails/${await seeded(p)}/audiences`); await p.getByRole('button', { name: 'Flip through' }).click(); const page = p.locator('iframe[title^="Page as"]').contentFrame(), h = page.locator('h1'); await expect(h).toHaveText('Review your plan before year end');
  await h.evaluate((e) => { e.ownerDocument.body.dataset.same = 'yes'; }); await p.getByRole('radio', { name: /^Standard/ }).focus(); await p.keyboard.press('ArrowUp'); await p.keyboard.press('ArrowUp'); await expect(h).toHaveText('A private review of your full plan'); await expect(p.getByRole('heading', { name: 'parts written for High Net Worth' })).toBeVisible();
  await expect(page.locator('body[data-same]')).toHaveCount(1); await p.getByRole('radio', { name: /^Standard/ }).check(); await expect(h).toHaveText('Review your plan before year end');
  await p.getByRole('button', { name: 'Only what differs' }).click(); await expect(p.getByRole('cell', { name: 'A private review of your full plan' })).toBeVisible();
});
test('a brief typed on the home screen becomes a draft that can be opened at once', async ({ as }) => {
  const p = await as('marketer'); await p.goto('/'); await p.getByLabel('Paste a brief').fill('Invite clients to a year-end planning review.'); await p.getByRole('button', { name: 'Turn it into a draft' }).click(); await p.waitForURL(/\/new/); await expect(p.getByLabel('Brief', { exact: true })).toHaveValue('Invite clients to a year-end planning review.');
  await p.getByLabel('Library', { exact: true }).selectOption({ label: 'Wealth Management' }); await p.getByLabel('Campaign name').fill('From the home brief'); await p.getByRole('button', { name: 'Write draft' }).click(); await expect(p.getByRole('heading', { level: 1, name: 'Your draft is ready' })).toBeVisible(); await p.keyboard.press('Escape'); await expect(p.getByRole('button', { name: 'Skip' })).toHaveCount(0); await p.getByRole('link', { name: 'Open draft' }).click(); await p.waitForURL(/\/emails\//);
});
test('on a phone the builder switches between page, sections and edit, and opens Edit for a refusal', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Phone panels'); await p.setViewportSize({ width: 390, height: 844 }); await p.goto(`/emails/${id}`); const show = p.getByRole('group', { name: 'Show' }), side = p.getByRole('complementary', { name: 'Details' });
  await expect(side).toBeHidden(); await show.getByRole('button', { name: 'Edit' }).click(); await expect(side).toBeVisible(); await expect(p.locator('iframe[title="Campaign preview"]')).toBeHidden(); await show.getByRole('button', { name: 'Page' }).click();
  const h = canvas(p).locator('h1'); await h.dblclick(); await p.keyboard.press('ControlOrMeta+A'); await p.keyboard.type('Guaranteed returns'); await p.keyboard.press('ControlOrMeta+Enter'); await expect(side.getByRole('alert')).toContainText('Not saved'); await expect(side.getByRole('button', { name: /^Use “long-term planning”/ })).toBeVisible();
});
test('on a phone a double tap starts editing wherever the text sits on the screen', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Phone double tap'); await p.setViewportSize({ width: 390, height: 844 });
  for (const y of [140, 330, 520, 640, 690]) {
    await p.goto(`/emails/${id}`); const h = canvas(p).locator('h1'); await expect(h).toBeVisible(); await expect(p.getByRole('button', { name: 'Run checks' })).toBeVisible(); await p.waitForTimeout(400);
    const at = (await h.boundingBox())!; await p.evaluate((d) => scrollBy({ top: d, behavior: 'instant' }), at.y - y); const box = (await h.boundingBox())!; await p.mouse.dblclick(box.x + 40, box.y + 15, { delay: 30 }); await expect(canvas(p).locator('[contenteditable=true]'), `text ${y} px from the top`).toHaveCount(1);
    await expect.poll(async () => { const e = (await canvas(p).locator('[contenteditable=true]').boundingBox())!, bar = (await p.getByRole('form', { name: 'Ask Galley' }).boundingBox())!; return e.y >= 64 && e.y + 40 < bar.y; }, `text ${y} px from the top stays readable`).toBe(true);
  }
});
test('seeded campaigns and admin screens fit a phone', async ({ as }) => {
  for (const [who, paths] of [['admin', ['/', '/reviews', '/admin/people', '/admin/modules', '/admin/modules/hero_image', ...['', '/audiences', '/checks', '/review', '/release', '/history'].map((x) => `SEEDED${x}`)]]] as const) { const p = await as(who), id = await seeded(p); await p.setViewportSize({ width: 390, height: 844 }); for (const x of paths) { await p.goto(x.replace('SEEDED', `/emails/${id}`), { waitUntil: 'networkidle' }); expect([x, await p.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth))]).toEqual([x, 0]); } }
});
test('each correction is pinned to the line it corrected, whether the draft assembles or is skipped', async ({ as }) => {
  const p = await as('marketer'); for (const skip of [false, true]) {
    await p.goto('/new'); await p.getByLabel('Library', { exact: true }).selectOption({ label: 'Wealth Management' }); await p.getByLabel('Task ID').fill('WF-1001'); await p.getByRole('button', { name: 'Get brief' }).click(); await expect(p.getByLabel('Brief', { exact: true })).not.toHaveValue(''); await p.getByRole('button', { name: 'Write draft' }).click();
    const pin = p.getByRole('button', { name: 'Correction 1' }), head = canvas(p, 'Draft preview').locator('[data-g-el]').filter({ has: p.locator('h1') }); if (skip) await p.getByRole('button', { name: 'Skip' }).click(); await expect(p.getByTestId('ai-caught').getByText('Hero with image, headline')).toBeVisible();
    await expect(pin).toBeVisible(); await expect.poll(async () => Math.abs((await pin.boundingBox())!.y - (await head.boundingBox())!.y)).toBeLessThan(6);
  }
  await axe(p, 'draft arrived');
});
test('the states a page load does not show are accessible too', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Axe states'); await p.goto(`/emails/${id}`); const h = canvas(p).locator('h1'); await expect(h).toBeVisible(); await p.keyboard.press('ControlOrMeta+K'); await expect(p.getByRole('listbox', { name: 'Results' }).getByRole('option').first()).toBeVisible(); await axe(p, 'palette'); await p.keyboard.press('Escape');
  await h.dblclick(); await p.keyboard.press('ControlOrMeta+A'); await p.keyboard.type('Guaranteed returns'); await p.keyboard.press('ControlOrMeta+Enter'); await expect(p.getByRole('group', { name: 'Allowed here' })).toBeVisible(); await axe(p, 'refusal');
  await p.goto(`/emails/${await seeded(p)}/audiences`); await p.getByRole('button', { name: 'Flip through' }).click(); await p.getByRole('radio', { name: /^High Net Worth/ }).check(); await expect(p.getByRole('heading', { name: 'parts written for High Net Worth' })).toBeVisible(); await axe(p, 'flip through'); await p.getByRole('button', { name: 'Only what differs' }).click(); await axe(p, 'only what differs');
  const all = (await (await p.request.get('/api/v1/emails?page_size=50')).json()).data as { id: string; name: string }[]; await p.goto(`/emails/${all.find((e) => e.name === 'Retirement income workshop')!.id}/review`); await expect(p.getByRole('heading', { name: 'Signed by everyone' })).toBeVisible(); await axe(p, 'signed');
});
