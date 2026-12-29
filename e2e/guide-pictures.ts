// Walks the steps in docs/guide on a running Galley and takes the guide's pictures on the way, so words and pictures stay true together.
// It creates a campaign, so point it at a practice copy with fresh demo data: GUIDE_URL=http://localhost:4850 pnpm --filter @galley/e2e guide:pictures
import { fileURLToPath } from 'node:url'; import { chromium, expect, type Locator, type Page } from '@playwright/test';
const WEB = process.env.GUIDE_URL; if (!WEB) throw new Error('Set GUIDE_URL to a practice copy of Galley.');
const out = fileURLToPath(new URL('../apps/web/public/help-images/', import.meta.url)), b = await chromium.launch(), say = (s: string) => console.log('ok', s);
const as = async (r: string) => { const c = await b.newContext({ baseURL: WEB, viewport: { width: 1360, height: 850 }, reducedMotion: 'reduce' }); expect((await c.request.post('/api/v1/auth/login', { data: { email: `${r}@acme.example`, password: 'galley-demo' }, headers: { origin: WEB } })).status()).toBe(200); const p = await c.newPage(); p.setDefaultTimeout(15_000); return p; };
const shot = async (p: Page, n: string) => { await p.waitForTimeout(900); await p.screenshot({ path: `${out}${n}.png` }); say(`picture ${n}`); };
const pick = async (p: Page, box: Locator, option: string) => { await box.click(); await p.getByRole('option', { name: option }).first().click(); };
const m = await as('marketer');
async function campaign() {
  await m.goto('/'); await expect(m.getByRole('link', { name: 'New campaign' }).first()).toBeVisible(); await shot(m, 'home');
  await m.getByRole('link', { name: 'New campaign' }).first().click(); await expect(m.getByText('From a template')).toBeVisible(); await expect(m.getByText('From modules')).toBeVisible();
  await pick(m, m.getByLabel('Library', { exact: true }), 'Wealth Management'); await pick(m, m.getByLabel('Template', { exact: true }), 'Client invitation'); await m.getByLabel('Task ID').fill('WF-1001'); await m.getByRole('button', { name: 'Get brief' }).click(); await expect(m.getByLabel('Brief', { exact: true })).not.toHaveValue('');
  await m.getByLabel('Campaign name').fill('Spring planning reviews'); await m.getByRole('button', { name: 'Write draft' }).click(); await m.getByRole('link', { name: 'Open draft' }).click(); say('draft from a brief');
  const outline = m.getByRole('complementary', { name: 'Sections' }), details = m.getByRole('complementary', { name: 'Details' }), hero = outline.getByRole('button', { name: /^Hero with image/ }).first();
  await hero.click(); await expect(outline.getByRole('button', { name: 'Settings' })).toBeVisible(); await expect(m.getByRole('button', { name: 'Add a section' })).toBeVisible(); await shot(m, 'builder');
  await details.getByRole('button', { name: 'Button' }).click(); await m.getByLabel('Fill color: custom hex').fill('#FF00FF'); await m.getByRole('button', { name: 'Use' }).last().click(); await expect(m.getByText('Not saved: this breaks a brand rule')).toBeVisible(); await shot(m, 'refused'); await m.getByRole('button', { name: 'Fill color: Cobalt' }).click(); await expect(m.getByText('Not saved: this breaks a brand rule')).toHaveCount(0); say('refusal and one-click fix');
  await hero.click(); await m.keyboard.press('Escape'); await m.keyboard.press('/'); await m.getByRole('textbox', { name: /Ask Galley/ }).fill('Make it shorter and move the checklist to the top'); await m.keyboard.press('Enter'); await expect(m.getByRole('button', { name: /^Accept/ }).first()).toBeVisible({ timeout: 30_000 }); await shot(m, 'ask'); say('Ask Galley');
  await m.reload(); await hero.click(); await m.getByRole('button', { name: 'Apply Segment Set' }).click(); await expect(m.getByLabel('Audience', { exact: true })).toBeVisible(); say('segment set');
  const id = new URL(m.url()).pathname; await m.goto(`${id}/audiences`); await expect(m.getByTestId('variant')).toHaveCount(3); await expect(m.getByText('Only what differs')).toBeVisible(); await expect(m.getByText('Flip through')).toBeVisible(); await m.getByRole('button', { name: 'Write for each audience' }).first().waitFor(); await shot(m, 'audiences');
  await m.getByRole('button', { name: 'Details' }).click(); for (const n of ['Make a copy', 'Archive']) await expect(m.getByRole('dialog').getByRole('button', { name: n, exact: true })).toBeVisible(); say('details dialog');
}
async function review() {
  const legal = await as('legal'); await legal.goto('/reviews'); await legal.getByRole('link', { name: /Quarterly market commentary|Open the proof/ }).first().click(); await expect(legal.getByText('Your turn to sign')).toBeVisible(); await expect(legal.getByRole('button', { name: 'Request changes' })).toBeDisabled(); await shot(legal, 'review');
  await legal.goto('/'); await legal.goto('/reviews'); await legal.getByRole('link', { name: 'Retirement income workshop' }).first().click(); await legal.waitForURL(/\/emails\//); const base = new URL(legal.url()).pathname.split('/').slice(0, 3).join('/'); await legal.goto(`${base}/review`); await expect(legal.getByText('Signed by everyone')).toBeVisible(); await shot(legal, 'signed');
}
async function admin() {
  const p = await as('brand'); await p.goto('/admin/brand'); for (const n of ['Read guidelines', 'Add color', 'Add logo', 'Add term', 'Add disclaimer', 'Save Brand Book']) await expect(p.getByRole('button', { name: n })).toBeVisible(); await shot(p, 'brand-book');
  await p.goto('/admin/libraries'); await expect(p.getByText('Approval steps')).toBeVisible(); await p.goto('/admin/modules/cta_band'); await p.getByRole('button', { name: 'Heading', exact: true }).click(); await expect(p.getByLabel('Lock. Nobody can change this in a campaign.')).toBeVisible(); say('rules');
  await p.goto('/signatures/people'); for (const n of ['Update people', 'Add someone by hand']) await expect(p.getByRole('button', { name: n })).toBeVisible();
  await p.goto('/signatures/rollout'); for (const n of ['Send to 2 pilot people', 'Send to everyone', 'Put earlier signatures back', 'Stop offering to everyone']) await expect(p.getByRole('button', { name: n })).toBeVisible(); await shot(p, 'rollout');
  await p.goto('/signatures'); await p.getByRole('link', { name: 'Acme signature' }).click(); await expect(p.getByRole('button', { name: 'Next person' })).toBeVisible(); await expect(p.getByRole('button', { name: 'Add a part' })).toBeVisible(); await shot(p, 'signature');
  const s = await as('admin'); await s.goto('/admin/people'); await s.getByRole('button', { name: 'Add person' }).click(); await expect(s.getByLabel('First password')).toBeVisible(); await s.goto('/admin/settings'); for (const n of ['Connect a platform', 'Add tool server']) await expect(s.getByRole('button', { name: n })).toBeVisible(); await expect(s.getByText('Draft writer', { exact: true })).toBeVisible(); say('people and connections');
}
const done = await Promise.allSettled([campaign(), review(), admin()]); await b.close();
for (const r of done) if (r.status === 'rejected') { console.error(String(r.reason).slice(0, 900)); process.exitCode = 1; }
