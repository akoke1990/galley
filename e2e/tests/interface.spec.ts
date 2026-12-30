import { AxeBuilder } from '@axe-core/playwright'; import type { Page } from '@playwright/test'; import { WEB } from '../env.js'; import { canvas, choose, expect, test } from './kit.js';
/** The behaviour the open source parts bring, and the promise that nothing lies over the page. */
async function axe(p: Page, state: string) { await p.waitForTimeout(500); const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).exclude('iframe').analyze(); expect([state, r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)]).toEqual([state, []]); }
async function make(p: Page, name: string) { const o = { headers: { origin: WEB } }, libs = (await (await p.request.get('/api/v1/libraries')).json()).data, lib = (await (await p.request.get(`/api/v1/libraries/${libs.find((l: { key: string }) => l.key === 'wealth_management').id}`)).json()).data; const r = await p.request.post('/api/v1/emails', { ...o, data: { name, template_id: lib.templates.find((t: { name: string }) => t.name === 'Client invitation').id } }); expect(r.status()).toBe(201); return (await r.json()).data.email.id as string; }
const seeded = async (p: Page) => ((await (await p.request.get('/api/v1/emails?q=Year-end%20planning%20review')).json()).data as { id: string; name: string }[]).find((e) => e.name === 'Year-end planning review')!.id;
const wide = (p: Page) => p.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));

test('a list works from the keyboard, and gives focus back', async ({ as }) => {
  const p = await as('marketer'); await p.goto('/new'); await choose(p.getByLabel('Library', { exact: true }), 'Wealth Management'); const box = p.getByLabel('Library', { exact: true });
  await box.focus(); await p.keyboard.press('Enter'); const list = p.getByRole('listbox'); await expect(list).toBeVisible(); await axe(p, 'list open'); await p.keyboard.type('Ret'); await p.keyboard.press('Enter'); await expect(list).toBeHidden(); await expect(box).toContainText('Retail Banking'); await expect(box).toBeFocused();
  await p.keyboard.press('Enter'); await expect(list).toBeVisible(); await p.keyboard.press('Escape'); await expect(list).toBeHidden(); await expect(box).toContainText('Retail Banking'); await expect(box).toBeFocused();
});
test('a long list can be narrowed by typing, also on a phone', async ({ as }) => {
  const p = await as('admin'); for (const width of [1440, 390]) {
    await p.setViewportSize({ width, height: 844 }); await p.goto('/audit'); const box = p.getByRole('combobox', { name: 'Show' }); await expect(box).toBeVisible(); await box.focus(); await p.keyboard.press('Enter'); const all = p.getByRole('option'); await expect(all).toHaveCount(11);
    await p.keyboard.type('refus'); await expect(all).toHaveText(['Refused edits']); await axe(p, `narrowed list at ${width}`); expect(await wide(p)).toBe(0); await p.keyboard.press('Enter'); await expect(all).toHaveCount(0); await expect(box).toContainText('Refused edits'); await expect(box).toBeFocused();
  }
});
test('Tab goes through the workspace in reading order and never gets stuck', async ({ as }) => {
  const p = await as('marketer'); await p.goto(`/emails/${await seeded(p)}`); await expect(canvas(p).locator('h1')).toBeVisible(); await p.getByRole('button', { name: 'Details', exact: true }).focus(); const seen: string[] = [];
  for (let i = 0; i < 90; i++) { await p.keyboard.press('Tab'); seen.push(await p.evaluate(() => { const e = document.activeElement!; return e.id === 'ask-galley' ? 'ask' : e.getAttribute('aria-label') ?? e.textContent ?? ''; })); if (seen.at(-1) === 'Edit') break; }
  const at = ['Email settings', 'Dark mode', 'Run checks', 'ask', 'Edit'].map((x) => seen.findIndex((y) => y.startsWith(x))); expect([seen.join(' | '), at.includes(-1)]).toEqual([seen.join(' | '), false]); expect([...at].sort((a, b) => a - b)).toEqual(at);
});
test('a dialog starts at its first field, keeps focus inside, and a list in it closes first', async ({ as }) => {
  const p = await as('admin'); await p.goto('/admin/people'); const open = p.getByRole('button', { name: 'Add person' }); await open.click(); const d = p.getByRole('dialog'); await expect(d.getByLabel('Name', { exact: true })).toBeFocused();
  for (let i = 0; i < 14; i++) { await p.keyboard.press('Tab'); await expect.poll(() => p.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))).toBe(true); }
  await d.getByLabel('Role', { exact: true }).click(); await expect(p.getByRole('listbox')).toBeVisible(); await p.keyboard.press('Escape'); await expect(p.getByRole('listbox')).toBeHidden(); await expect(d).toBeVisible(); await p.keyboard.press('Escape'); await expect(d).toBeHidden(); await expect(open).toBeFocused();
});
test('a drawing-only button says what it does, on hover and on focus', async ({ as }) => {
  const p = await as('marketer'); await p.goto(`/emails/${await seeded(p)}`); const b = p.getByRole('button', { name: 'Dark mode' }); await expect(b).toBeVisible(); await b.hover(); const tip = p.locator('[data-tip]').filter({ hasText: 'Dark mode' }); await expect(tip).toBeVisible(); await p.keyboard.press('Escape'); await expect(tip).toBeHidden();
  await p.mouse.move(2, 2); await p.getByRole('button', { name: 'Email settings' }).focus(); await p.keyboard.press('Tab'); await b.focus(); await expect(tip).toBeVisible();
});
test('nothing in the workspace lies over the page', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Clear page');
  for (const [w, h] of [[1440, 900], [1024, 768], [390, 844]] as const) {
    await p.setViewportSize({ width: w, height: h }); await p.goto(`/emails/${id}`); const line = canvas(p).getByText('Book a planning review').first(); await expect(line).toBeVisible(); await expect(p.getByRole('form', { name: 'Ask Galley' })).toBeVisible();
    await line.scrollIntoViewIfNeeded(); await p.evaluate(() => scrollBy({ top: 200, behavior: 'instant' })); await line.click(); await p.waitForTimeout(700);
    // Anything drawn over the page that is not the selection itself would catch a click meant for the page.
    const over = await p.evaluate(() => { const f = document.querySelector('iframe[title="Campaign preview"]')!.getBoundingClientRect(), roof = Math.max(0, ...[...document.querySelectorAll('[data-roof]')].filter((e) => getComputedStyle(e).position === 'sticky').map((e) => e.getBoundingClientRect()).filter((r) => r.height < innerHeight / 2).map((r) => r.bottom)), floor = document.querySelector('[data-over-page]')!.getBoundingClientRect().top, hit = new Set<string>(); for (let y = Math.max(f.top, roof) + 6; y < Math.min(f.bottom, floor) - 6; y += 12) for (let x = f.left + 6; x < f.right - 24; x += 24) { const e = document.elementFromPoint(x, y); if (e && e.tagName !== 'IFRAME') hit.add(`${e.tagName} ${e.getAttribute('aria-label') ?? e.textContent?.slice(0, 30)}`); } return [...hit]; });
    expect([w, over]).toEqual([w, []]); expect([w, await wide(p)]).toEqual([w, 0]); await axe(p, `selected at ${w}`);
  }
});
test('the side by side views show the desktop layout on a wide screen', async ({ as }) => {
  const p = await as('marketer'), id = await seeded(p); const size = (title: string) => p.locator(`iframe[title^="${title}"]`).first().evaluate((e) => (e as HTMLIFrameElement).contentWindow!.innerWidth);
  await p.goto(`/emails/${id}/audiences`); await expect(p.locator('iframe').first()).toBeVisible(); expect(await p.locator('iframe').first().evaluate((e) => (e as HTMLIFrameElement).contentWindow!.innerWidth)).toBeGreaterThanOrEqual(600);
  await p.getByRole('button', { name: 'Flip through' }).click(); await expect(p.locator('iframe').first()).toBeVisible(); expect(await p.locator('iframe').first().evaluate((e) => (e as HTMLIFrameElement).contentWindow!.innerWidth)).toBeGreaterThanOrEqual(600);
  await p.goto(`/emails/${id}/history`); await expect(p.locator('iframe[title^="Page at version"]')).toBeVisible(); expect(await size('Page at version')).toBeGreaterThanOrEqual(600);
  await p.setViewportSize({ width: 390, height: 844 }); await p.goto(`/emails/${id}/audiences`); await p.getByRole('button', { name: 'Flip through' }).click(); await expect(p.locator('iframe').first()).toBeVisible(); expect(await wide(p)).toBe(0); await p.getByRole('radio', { name: /^High Net Worth/ }).check(); expect(await wide(p)).toBe(0);
});
test('a phone reaches the section actions and the campaign details', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Phone actions'); await p.setViewportSize({ width: 390, height: 844 }); await p.goto(`/emails/${id}`); await canvas(p).locator('h1').click(); const more = p.getByRole('button', { name: 'Actions for Hero with image' }); await expect(more).toBeVisible(); await more.click(); await expect(p.getByRole('menuitem', { name: 'Duplicate' })).toBeVisible(); await axe(p, 'section menu on a phone'); await p.keyboard.press('Escape'); await expect(p.getByRole('menu')).toBeHidden();
  await p.evaluate(() => scrollTo({ top: 0, behavior: 'instant' })); await p.getByRole('button', { name: 'More about this campaign' }).click(); await p.getByRole('menuitem', { name: 'Details' }).click(); await expect(p.getByTestId('content-hash')).toHaveText(/^[0-9a-f]{64}$/); expect(await wide(p)).toBe(0); await axe(p, 'details on a phone');
});
test('text formatting on a phone stays inside the page', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Phone formatting'); await p.setViewportSize({ width: 390, height: 844 }); await p.goto(`/emails/${id}`); await canvas(p).locator('h1').dblclick(); const bar = p.getByRole('toolbar', { name: 'Text formatting' }); await expect(bar).toBeVisible(); expect(await wide(p)).toBe(0); const b = (await bar.boundingBox())!; expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.width).toBeLessThanOrEqual(390);
});
test('the page holds still until someone has finished clicking', async ({ as }) => {
  const p = await as('marketer'), id = await make(p, 'Holds still'), h = canvas(p).locator('h1'), bar = p.getByRole('toolbar', { name: 'Text formatting' }), top = async () => (await h.boundingBox())!.y; await p.setViewportSize({ width: 390, height: 844 });
  // Low on a phone's screen, a chosen headline moves up to clear the Ask bar. One click asks for that, and a double-click right after it must not miss because of it.
  for (const first of [true, false]) {
    await p.goto(`/emails/${id}`); const at = (await h.boundingBox())!, x = at.x + 40, y = at.y + 15; expect(at.y).toBeGreaterThan(560);
    if (first) { await p.mouse.click(x, y); await p.waitForTimeout(400); }
    await p.mouse.click(x, y); await p.waitForTimeout(250); await p.mouse.down({ clickCount: 2 }); await p.waitForTimeout(90); await p.mouse.up({ clickCount: 2 }); await expect(bar).toBeVisible();
    // Then it moves, and the formatting ends up below the app's own bar.
    await expect.poll(top).toBeLessThan(at.y - 200); await p.waitForTimeout(600); expect((await bar.boundingBox())!.y).toBeGreaterThanOrEqual(64);
  }
});
test('a reader without editing rights can open the details but not change them', async ({ as }) => {
  const p = await as('viewer'); await p.goto(`/emails/${await seeded(p)}`); await p.getByRole('button', { name: 'Details', exact: true }).click(); const d = p.getByRole('dialog'); await expect(d.getByTestId('content-hash')).toBeVisible(); await expect(d.getByRole('textbox')).toHaveCount(0);
});
