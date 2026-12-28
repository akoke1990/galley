import { test as base, expect, type BrowserContext, type Locator, type Page } from '@playwright/test'; import { WEB } from '../env.js';
export type Role = 'admin' | 'brand' | 'marketer' | 'retail' | 'lead' | 'reviewer' | 'legal' | 'viewer';
/** One signed-in browser context per role, kept for the worker's lifetime. */
export const test = base.extend<object, { as: (r: Role) => Promise<Page>; ctx: (r: Role) => Promise<BrowserContext> }>({
  ctx: [async ({ browser }, use) => { const made = new Map<Role, Promise<BrowserContext>>(); await use((r) => { if (!made.has(r)) made.set(r, (async () => { const c = await browser.newContext({ baseURL: WEB, viewport: { width: 1440, height: 950 } }), x = await c.request.post('/api/v1/auth/login', { data: { email: `${r}@acme.example`, password: 'galley-demo' }, headers: { origin: WEB } }); expect(x.status()).toBe(200); return c; })()); return made.get(r)!; }); for (const c of made.values()) await (await c).close(); }, { scope: 'worker' }],
  as: [async ({ ctx }, use) => { await use(async (r) => (await ctx(r)).newPage()); }, { scope: 'worker' }],
});
export const canvas = (p: Page, title = 'Campaign preview') => p.frameLocator(`iframe[title="${title}"]`);
/** Waits for the save made by an action to land before going on. */
export async function saved(p: Page, act: () => Promise<unknown>) { const r = p.waitForResponse((x) => /\/content$/.test(x.url()) && x.request().method() === 'PATCH', { timeout: 15_000 }); await act(); const x = await r; await expect(p.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible(); return x; }
export async function fillLine(p: Page, box: Locator, v: string) { await box.fill(v); return saved(p, () => box.press('Enter')); }
/** Picks from a list by its words. Works on the app's own list and on a plain select. */
export async function choose(box: Locator, label: string | RegExp) { await expect(box).toBeVisible(); if (typeof label === 'string' && (await box.evaluate((e) => e.tagName === 'SELECT'))) { await box.selectOption({ label }); return; } await box.click(); await box.page().getByRole('option', { name: label, exact: true }).click(); await expect(box).toContainText(label); }
/** Every choice a list offers, in order. */
export async function choices(box: Locator) { await box.click(); const all = box.page().getByRole('option'); await expect(all.first()).toBeVisible(); const l = await all.allInnerTexts(); await box.page().keyboard.press('Escape'); await expect(all).toHaveCount(0); return l; }
export { expect };
