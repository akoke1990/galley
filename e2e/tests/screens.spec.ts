import { AxeBuilder } from '@axe-core/playwright'; import { expect, test, type Role } from './kit.js';
// Playwright's trace recorder tries to run in the script-free preview frame. The same screens log nothing without it.
const RECORDER = /^Blocked script execution in 'about:srcdoc'/;
const list: [string, Role | null][] = [['/login', null], ['/', 'marketer'], ['/new', 'marketer'], ['/renders', 'marketer'], ['/images', 'brand'], ['/reviews', 'lead'], ['/connections', 'marketer'], ['/connect/device', 'marketer'], ['/admin/brand', 'brand'], ['/admin/modules', 'brand'], ['/admin/modules/hero_image', 'brand'], ['/admin/segments', 'brand'], ['/admin/libraries', 'brand'], ['/admin/people', 'admin'], ['/admin/settings', 'admin'], ['/audit', 'admin'], ...['', '/audiences', '/checks', '/review', '/translations', '/release', '/history'].map((x): [string, Role] => [`EMAIL${x}`, 'admin'])];
for (const [path, role] of list) test(`${path} is accessible and error-free`, async ({ as, page }) => {
  const p = role ? await as(role) : page, errors: string[] = []; p.on('console', (m) => { if (m.type() === 'error' && !RECORDER.test(m.text())) errors.push(m.text()); }); p.on('pageerror', (e) => errors.push(e.message)); let to = path;
  if (path.startsWith('EMAIL')) { const all = (await (await p.request.get('/api/v1/emails?q=Year-end%20planning%20review')).json()).data as { id: string; name: string }[]; to = path.replace('EMAIL', `/emails/${all.find((e) => e.name === 'Year-end planning review')!.id}`); }
  await p.goto(to, { waitUntil: 'networkidle' }); await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
  await p.waitForTimeout(300); expect(errors).toEqual([]);
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).exclude('iframe').analyze(); expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]!.target}`)).toEqual([]); expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
