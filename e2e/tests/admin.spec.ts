import { AxeBuilder } from '@axe-core/playwright'; import type { Page } from '@playwright/test'; import { SANDBOX, WEB } from '../env.js'; import { choose, expect, test } from './kit.js';
const clean = async (p: Page) => { await p.waitForTimeout(500); const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).exclude('iframe').analyze(); expect(r.violations.map((v) => `${v.id}: ${v.nodes[0]!.target}`)).toEqual([]); expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0); };
test.describe.configure({ mode: 'serial' });
test('someone new signs in with a work account and gets the role of their company group', async ({ browser, as }) => {
  const c = await browser.newContext({ baseURL: WEB }), p = await c.newPage(); await p.goto('/login'); await p.getByLabel('Email').fill('new.marketer@acme.example');
  const go = p.getByRole('button', { name: 'Continue with your work account' }); await expect(go).toBeVisible(); await clean(p); await go.click(); await p.getByRole('button', { name: /Noor Haddad/ }).click(); await p.waitForURL((u) => u.origin === WEB && u.pathname === '/'); await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); await c.close();
  const a = await as('admin'); await a.goto('/admin/people'); const row = a.getByRole('row', { name: /Noor Haddad/ }); await expect(row).toContainText('Marketer'); await expect(row).toContainText('From the directory'); await expect(row).toContainText('Work account'); await clean(a);
  await row.getByRole('button', { name: 'Edit Noor Haddad' }).click(); await choose(a.getByLabel('Role', { exact: true }), 'Viewer'); await a.getByRole('button', { name: 'Save', exact: true }).click(); await expect(row).not.toContainText('From the directory');
  await row.getByRole('button', { name: 'Edit Noor Haddad' }).click(); await a.getByRole('button', { name: 'Let the directory set the role' }).click(); await expect(row).toContainText('From the directory');
});
test('work accounts can be required, and a super admin still has a way in', async ({ browser, as }) => {
  const a = await as('admin'); await a.goto('/admin/sign-in'); await clean(a); await a.getByRole('button', { name: 'Test the address' }).click(); await expect(a.getByText(/sign-in service answers/)).toBeVisible();
  await a.getByRole('button', { name: 'Require work accounts' }).click(); await clean(a); await a.getByRole('alertdialog').getByRole('button', { name: 'Require them' }).click(); await expect(a.getByRole('button', { name: 'Stop requiring it' })).toBeVisible();
  const c = await browser.newContext({ baseURL: WEB }), p = await c.newPage();
  try {
    await p.goto('/login'); await p.getByLabel('Email').fill('viewer@acme.example'); await expect(p.getByText('Your company signs in with work accounts.')).toBeVisible(); await expect(p.getByLabel('Password')).toHaveCount(0); await clean(p);
    await p.getByRole('button', { name: 'Super admins can use a password' }).click(); await p.getByLabel('Password').fill('galley-demo'); await p.getByRole('button', { name: 'Sign in', exact: true }).click(); await expect(p.getByRole('alert').filter({ hasText: /work account|single sign-on/i })).toBeVisible();
    await p.getByLabel('Email').fill('admin@acme.example'); await p.getByRole('button', { name: 'Super admins can use a password' }).click(); await p.getByLabel('Password').fill('galley-demo'); await p.getByRole('button', { name: 'Sign in', exact: true }).click(); await p.waitForURL((u) => u.pathname === '/');
  } finally { await a.getByRole('button', { name: 'Stop requiring it' }).click(); await expect(a.getByRole('button', { name: 'Require work accounts' })).toBeVisible(); await c.close(); }
  await p.close().catch(() => undefined);
});
test('saving one part of the sign-in settings keeps unsaved work in another', async ({ as }) => {
  const a = await as('admin'); await a.goto('/admin/sign-in'); await a.getByRole('button', { name: 'Add group' }).click(); const last = a.getByLabel('Group name or ID').last(); await last.fill('Interns');
  const domains = a.getByLabel('Your email domains'); await domains.fill('acme.example, acme.test'); await a.getByRole('button', { name: 'Save service' }).click(); await expect(a.getByText('Sign-in service saved.')).toBeVisible(); await expect(last).toHaveValue('Interns');
  await domains.fill('acme.example'); await a.getByRole('button', { name: 'Save service' }).click(); await expect(domains).toHaveValue('acme.example'); await expect(last).toHaveValue('Interns');
});
test('a sign-in that fails says why', async ({ page }) => { await page.goto('/login?sso_error=no_account'); await expect(page.getByRole('alert').filter({ hasText: 'You do not have a Galley account yet' })).toBeVisible(); await clean(page); });
test('a directory token is shown once, works, and stops when revoked', async ({ as }) => {
  const a = await as('admin'); await a.goto('/admin/sign-in'); await a.getByLabel('Token name').fill('Browser test'); await a.getByRole('button', { name: 'Create token' }).click();
  const box = a.getByRole('dialog', { name: 'Copy your token now' }), token = await box.locator('code').innerText(), url = (await a.getByText(/\/scim\/v2$/).innerText()).trim(), ask = () => a.request.get(`${url}/Users`, { headers: { authorization: `Bearer ${token}` } }); await clean(a); expect((await ask()).status()).toBe(200);
  await a.getByRole('button', { name: 'I have copied it' }).click(); await expect(a.getByText(token)).toHaveCount(0); await a.getByRole('button', { name: 'Revoke Browser test' }).click(); await a.getByRole('alertdialog').getByRole('button', { name: 'Revoke it' }).click(); await expect(a.getByRole('button', { name: 'Revoke Browser test' })).toHaveCount(0); expect((await ask()).status()).toBe(401);
});
test('guidelines become rules only after an admin picks and saves them', async ({ as }) => {
  const p = await as('brand'); await p.goto('/admin/brand'); await p.getByRole('button', { name: 'Read guidelines' }).click();
  await p.getByLabel('Guideline document').setInputFiles({ name: 'guide.md', mimeType: 'text/markdown', buffer: Buffer.from('Teal: #0A7E8C\n\nNever say "zero worry". Say "less worry" instead.\n') }); const d = p.getByRole('dialog', { name: 'Rules found in guide.md' }); await expect(d.getByRole('checkbox')).toHaveCount(2); await clean(p);
  await d.getByRole('checkbox', { name: /Teal/ }).uncheck(); await d.getByRole('button', { name: 'Add 1 to the Brand Book' }).click(); await expect(p.getByText('Unsaved changes')).toBeVisible(); await expect(p.locator('input[value="zero worry"]')).toBeVisible(); await expect(p.locator('input[value="Teal"]')).toHaveCount(0);
  await p.getByRole('button', { name: 'Discard' }).click(); await expect(p.getByText('No changes')).toBeVisible();
});
test('rule insights show what was stopped, and marketers cannot open them', async ({ as }) => {
  const m = await as('marketer'), mail = ((await (await m.request.get('/api/v1/emails?page_size=50')).json()).data as { id: string; name: string }[]).find((e) => e.name === 'Year-end planning review')!, e = (await (await m.request.get(`/api/v1/emails/${mail.id}`)).json()).data as { save_version: number };
  const r = await m.request.patch(`/api/v1/emails/${mail.id}/content`, { headers: { origin: WEB }, data: { save_version: e.save_version, ops: [{ op: 'update_settings', subject: 'Guaranteed returns for you' }] } }); expect(r.status()).toBe(403);
  const b = await as('brand'); await b.goto('/admin/insights'); await expect(b.getByRole('heading', { name: 'Words you never use' })).toBeVisible(); await b.getByText('Latest examples').first().click(); await clean(b); await b.setViewportSize({ width: 390, height: 844 }); await clean(b);
  expect((await m.request.get('/api/v1/insights/rules')).status()).toBe(403);
});
test('a tool server is added, limited to one tool, and gives a marketer a brief', async ({ as }) => {
  const set = (x: object) => fetch(`${SANDBOX}/tools/_set`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(x) }); await set({ reset: true });
  const a = await as('admin'); await a.goto('/admin/settings'); await a.getByRole('button', { name: 'Add tool server' }).click();
  await choose(a.getByLabel('Product'), 'Slack'); await expect(a.getByLabel('Client ID', { exact: true })).toBeVisible(); await clean(a);
  await choose(a.getByLabel('Product'), 'Sandbox work tool (sandbox)'); await a.getByRole('button', { name: 'Add', exact: true }).click(); await expect(a.getByText('Not signed in')).toBeVisible(); await clean(a);
  await a.getByRole('button', { name: 'Sign in', exact: true }).click(); await a.getByRole('button', { name: 'Allow' }).click(); await expect(a.getByText('Signed in. Now choose which tools')).toBeVisible();
  await a.getByRole('button', { name: 'List tools' }).click(); await expect(a.getByRole('button', { name: /^Allow / })).toHaveCount(5); await expect(a.getByText('Allow a tool first.')).toBeVisible(); await a.getByRole('button', { name: 'Allow get_task' }).click(); await a.getByRole('button', { name: 'Allow weekly_note' }).click();
  await choose(a.getByLabel('Tool', { exact: true }), 'Get task (get_task)'); await expect(a.getByLabel('Argument that takes the task ID')).toContainText('task_id'); await a.getByLabel('workspace').fill('acme'); await a.getByLabel('Try it with a task ID').fill('TASK-1'); await a.getByRole('button', { name: 'Try', exact: true }).click(); await expect(a.getByRole('region', { name: 'Brief text' })).toContainText('Rates are reviewed');
  await choose(a.getByLabel('Where the brief is'), 'task › fields › description'); await choose(a.getByLabel('Where the title is'), 'task › fields › summary'); await a.getByRole('button', { name: 'Save', exact: true }).first().click(); await expect(a.getByText('In use')).toBeVisible();
  const m = await as('marketer'); await m.goto('/new'); await choose(m.getByLabel('Pull from'), 'Sandbox work tool'); await m.getByLabel('Task ID').fill('TASK-1'); await m.getByRole('button', { name: 'Get brief' }).click(); await expect(m.getByLabel('Brief', { exact: true })).toHaveValue(/Rates are reviewed every quarter/); await expect(m.getByLabel('Campaign name')).toHaveValue('Spring rate update');
  await set({ note: 'Shares the note with everyone.' }); await a.getByRole('button', { name: 'Check for changes' }).click(); await expect(a.getByText('Changed, so off')).toBeVisible(); await expect(a.getByText('Shares the note with everyone.')).toBeVisible(); await clean(a); await a.setViewportSize({ width: 390, height: 844 }); await clean(a);
  await a.goto('/admin/settings'); await expect(a.getByText('1 tool to review')).toBeVisible(); await clean(a); await a.setViewportSize({ width: 1440, height: 950 });
  await a.getByRole('link', { name: /Sandbox work tool/ }).click(); await a.getByRole('button', { name: 'Disconnect' }).click(); await clean(a); await a.getByRole('alertdialog').getByRole('button', { name: 'Disconnect it' }).click(); await expect(a.getByText('No tool servers yet.')).toBeVisible();
  await m.reload(); await expect(m.getByLabel('Task ID')).toBeVisible(); await expect(m.getByRole('option', { name: 'Sandbox work tool' })).toHaveCount(0);
});
