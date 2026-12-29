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
  const a = await as('admin'); await a.goto('/admin/sign-in'); await clean(a); await a.getByRole('button', { name: /^Test / }).first().click(); await expect(a.getByText(/sign-in service answers/)).toBeVisible();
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
  const domains = a.getByRole('textbox', { name: 'Domains' }); await domains.fill('acme.example, acme.test'); await a.getByRole('button', { name: 'Save domains' }).click(); await expect(a.getByText('Domains saved.')).toBeVisible(); await expect(last).toHaveValue('Interns');
  await domains.fill('acme.example'); await a.getByRole('button', { name: 'Save domains' }).click(); await expect(domains).toHaveValue('acme.example'); await expect(last).toHaveValue('Interns');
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

test('HR changes are shown before they are saved, and a leaver loses the signature', async ({ as }) => {
  const p = await as('admin'); await p.goto('/signatures/people'); await p.getByRole('button', { name: 'Update people' }).click(); const box = p.getByRole('dialog'); await clean(p); await box.getByRole('button', { name: 'See what changed in BambooHR sandbox' }).click();
  await expect(box.getByText('No work email address')).toBeVisible(); await expect(box.getByRole('region', { name: 'New' })).toContainText('Ingrid Solheim'); await clean(p);
  // Looking changes nothing.
  expect((await (await p.request.get('/api/v1/people?q=Ingrid')).json()).data).toHaveLength(0);
  await box.getByRole('button', { name: /^Apply/ }).click(); await expect(box).toBeHidden(); const list = p.getByRole('list', { name: 'People' }); await expect(list.getByText('Ingrid Solheim')).toBeVisible();
  await list.getByRole('button', { name: 'Ingrid Solheim' }).click(); await expect(box.getByText('From HR').first()).toBeVisible(); await box.getByRole('button', { name: 'Change job title' }).click(); await box.getByLabel('Job title').fill('Senior Portfolio Manager'); await box.getByRole('button', { name: 'Save' }).click(); await expect(box.getByText('Corrected here')).toBeVisible(); await clean(p);
  await box.getByRole('button', { name: 'They have left' }).click(); await expect(box.getByText('This person has left')).toBeVisible(); await box.getByRole('button', { name: 'They are back' }).click(); await expect(box.getByText('This person has left')).toHaveCount(0);
});
test('Google and Microsoft say who uses which mail system, and an admin can choose for the rest', async ({ as }) => {
  const p = await as('admin'); await p.goto('/signatures/people?show=no_mail'); const box = p.getByRole('dialog'), list = p.getByRole('list', { name: 'People' }); await expect(list.getByText('Gabriel Nwosu')).toBeVisible();
  for (const [name, who] of [['Microsoft Entra ID sandbox', 'Ingrid Solheim'], ['Google Workspace directory sandbox', 'Gabriel Nwosu']] as const) { await p.getByRole('button', { name: 'Update people' }).click(); await box.getByRole('button', { name: `See what changed in ${name}` }).click(); await expect(box.getByRole('region', { name: 'Changing' })).toContainText(who); await clean(p); await box.getByRole('button', { name: /^Apply/ }).click(); await expect(box).toBeHidden(); }
  await p.goto('/signatures/people'); const row = (n: string) => list.getByRole('listitem').filter({ hasText: n }); await expect(row('Gabriel Nwosu')).toContainText('Google'); await expect(row('Felix Brandt')).toContainText('Microsoft 365'); await expect(row('Wren Abernathy')).toContainText('No mail system');
  await p.getByLabel('Choose Wren Abernathy').check(); await clean(p); await p.getByRole('button', { name: 'More for the chosen people' }).click(); await p.getByRole('menuitem', { name: 'They use Microsoft 365' }).click(); await expect(row('Wren Abernathy')).toContainText('Microsoft 365');
  await p.getByRole('button', { name: 'People settings' }).click(); await box.getByRole('button', { name: 'Add mail rule' }).click(); await clean(p); await box.getByLabel('Office 3 country').scrollIntoViewIfNeeded(); await expect(box.getByLabel('Office 3 country')).toHaveText('Germany');
});
test('assignment rules show who is left out, and saving covers them', async ({ as }) => {
  const p = await as('admin'); await p.goto('/signatures/assignment'); await expect(p.getByTestId('unassigned')).toContainText('Marguerite Dubois'); await p.getByRole('button', { name: 'Add rule' }).click(); await expect(p.getByText(/^All \d+ people are covered/)).toBeVisible(); await clean(p);
  await p.getByRole('searchbox', { name: 'Look someone up' }).fill('Marguerite'); await expect(p.getByText('Rule 2 gives them')).toBeVisible();
  await p.getByRole('button', { name: 'Save rules' }).click(); await expect(p.getByText('Rules saved.')).toBeVisible(); await expect(p.getByText('Unsaved changes')).toHaveCount(0); await p.reload(); await expect(p.getByText(/^All \d+ people are covered/)).toBeVisible();
});
test('one rollout covers Gmail and Outlook, and tells written from fetched', async ({ as }) => {
  const p = await as('admin'); await p.goto('/signatures/rollout'); const run = p.getByRole('region', { name: 'Latest run' }), step = p.getByRole('region', { name: 'Everyone' }), all = step.getByRole('button', { name: /^Send to/ });
  await expect(p.getByRole('region', { name: 'Google', exact: true })).toContainText('Set up'); await expect(p.getByRole('region', { name: 'Microsoft 365', exact: true })).toContainText('Set up');
  await expect(step).toContainText('Send this version to the pilot group in Gmail first.'); await expect(step).toContainText('Send this version to the pilot group in Outlook first.'); await expect(all).toBeDisabled();
  await p.getByRole('button', { name: 'Send to 2 pilot people' }).click(); await expect(run.getByText(/^2 done/)).toBeVisible(); await expect(run.getByText('Written', { exact: true })).toBeVisible(); await expect(run.getByText('Offered', { exact: true })).toBeVisible();
  // Gmail's pilot is over. Outlook's is not until the add-in has asked.
  await expect(step).toContainText('Waiting for someone in the pilot group to start a message in Outlook'); await expect(all).toBeEnabled(); await expect(p.getByRole('button', { name: /Waiting for Outlook to ask/ })).toBeVisible(); await clean(p);
  const [mail] = await Promise.all([p.waitForEvent('popup'), p.getByRole('link', { name: 'Open the sandbox message window' }).click()]); await clean(mail);
  await mail.getByLabel('Signed in as').selectOption({ label: 'Felix Brandt' }); await mail.getByLabel('Connection').selectOption({ label: 'Galley cannot be reached' }); await mail.getByRole('button', { name: 'New message' }).click(); await expect(mail.getByRole('status')).toContainText('keeps the signature saved in Outlook'); await expect(mail.getByLabel('Message', { exact: true })).toContainText('Signature saved in Outlook itself');
  await mail.getByLabel('Connection').selectOption({ label: 'Galley can be reached' }); await mail.getByRole('button', { name: 'New message' }).click(); await expect(mail.getByLabel('Message', { exact: true })).toContainText('Relationship Manager'); await expect(mail.getByLabel('Message', { exact: true })).not.toContainText('Signature saved in Outlook itself');
  await mail.getByLabel('Signed in as').selectOption({ label: 'Hana Kimura' }); await mail.getByRole('button', { name: 'New message' }).click(); await expect(mail.getByRole('status')).toContainText('keeps the signature saved in Outlook'); await mail.close();
  await p.reload(); await expect(p.getByRole('button', { name: /Fetched by Outlook Outlook has asked/ })).toBeVisible(); await expect(step).not.toContainText('have to wait in Outlook'); await all.click(); const box = p.getByRole('alertdialog'); await expect(box).toContainText('on Gmail.'); await expect(box).toContainText('on Outlook.'); await clean(p);
  await box.getByRole('button', { name: 'Send now' }).click(); await expect(run.getByRole('heading', { name: 'Everyone' })).toBeVisible(); await expect(run.getByRole('status')).toHaveText(/^\d+ done/); await clean(p);
  await p.setViewportSize({ width: 390, height: 844 }); expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390); await p.setViewportSize({ width: 1440, height: 900 });
  await p.getByRole('button', { name: 'Put earlier signatures back' }).click(); await box.getByRole('button', { name: 'Put them back' }).click(); await expect(run.getByRole('heading', { name: 'Earlier signatures put back' })).toBeVisible(); await expect(run.getByRole('status')).toHaveText(/^\d+ done/); await expect(p.getByRole('button', { name: /Earlier signature is back/ })).toBeVisible();
  await p.getByRole('button', { name: 'Stop offering to everyone' }).click(); await box.getByRole('button', { name: 'Stop offering' }).click(); await expect(run.getByRole('heading', { name: 'Stopped offering in Outlook' })).toBeVisible(); await expect(p.getByRole('button', { name: /No longer offered/ })).toBeVisible(); await clean(p);
});
test('a person opens their own page, corrects what is allowed and copies the result', async ({ as, browser }) => {
  const a = await as('admin'); await a.goto('/signatures/people'); await a.getByRole('button', { name: 'People settings' }).click(); const box = a.getByRole('dialog'); for (const f of ['Pronouns', 'Mobile']) await box.getByLabel(f, { exact: true }).check(); await clean(a); await box.getByRole('button', { name: 'Save' }).click(); await expect(box).toBeHidden();
  await a.getByLabel('Choose Hana Kimura').check(); await a.getByRole('button', { name: 'Make personal links' }).click(); await box.getByRole('button', { name: 'Make 1 link' }).click(); const url = (await box.getByText(/\/my-signature#/).textContent())!;
  const c = await browser.newContext({ baseURL: WEB, permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 390, height: 844 } }), p = await c.newPage(), sent: string[] = []; p.on('request', (r) => sent.push(r.url())); await p.goto(url); await expect(p.getByRole('heading', { level: 1, name: /Hana, here is/ })).toBeVisible(); await clean(p);
  await p.getByLabel('Pronouns').fill('she/her'); await p.getByRole('button', { name: 'Save changes' }).click(); await expect(p.frameLocator('iframe[title="Your signature"]').getByText('(she/her)')).toBeVisible();
  await p.getByRole('button', { name: 'Copy signature' }).click(); await expect(p.getByRole('button', { name: 'Copied' })).toBeVisible();
  const got = await p.evaluate(async () => { const [x] = await navigator.clipboard.read(); return { html: await (await x!.getType('text/html')).text(), text: await (await x!.getType('text/plain')).text() }; }); expect(got.html).toContain('<table'); expect(got.html).toContain('Hana Kimura'); expect(got.text).toContain('Hana Kimura (she/her)');
  // The key is after the #, so no address the browser asks for may carry it.
  expect(sent.filter((u) => u.includes(url.split('#')[1]!))).toEqual([]); await c.close();
});
test('a tool server is added, limited to one tool, and gives a marketer a brief', async ({ as }) => {
  const set = (x: object) => fetch(`${SANDBOX}/tools/_set`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(x) }); await set({ reset: true });
  const a = await as('admin'); await a.goto('/admin/settings'); await a.getByRole('button', { name: 'Add tool server' }).click();
  await choose(a.getByLabel('Product'), 'Slack'); await expect(a.getByLabel('Client ID', { exact: true })).toBeVisible(); await clean(a);
  await choose(a.getByLabel('Product'), 'Sandbox work tool (sandbox)'); await a.getByRole('button', { name: 'Add', exact: true }).click(); await expect(a.getByText('Not signed in')).toBeVisible(); await clean(a);
  await a.getByRole('button', { name: 'Sign in', exact: true }).click(); await a.getByRole('button', { name: 'Allow' }).click(); await expect(a.getByText('Signed in. Now choose which tools')).toBeVisible();
  await a.getByRole('button', { name: 'List tools' }).click(); await expect(a.getByRole('button', { name: /^Allow / })).toHaveCount(5); await expect(a.getByText('Allow a tool first.')).toBeVisible(); await a.getByRole('button', { name: 'Allow get_task' }).click(); await a.getByRole('button', { name: 'Allow weekly_note' }).click();
  await choose(a.getByLabel('Tool', { exact: true }), 'Get task (get_task)'); await expect(a.getByLabel('Argument that takes the task ID')).toContainText('task_id'); await a.getByLabel('workspace').fill('acme'); await a.getByLabel('Try it with a task ID').fill('TASK-1'); await a.getByRole('button', { name: 'Try', exact: true }).click(); await expect(a.getByRole('region', { name: 'Brief text' })).toContainText('Rates are reviewed');
  await choose(a.getByLabel('Where the brief is'), /task › fields › description/); await choose(a.getByLabel('Where the title is'), /task › fields › summary/); await a.getByRole('button', { name: 'Save', exact: true }).first().click(); await expect(a.getByText('In use')).toBeVisible();
  const m = await as('marketer'); await m.goto('/new'); await choose(m.getByLabel('Pull from'), 'Sandbox work tool'); await m.getByLabel('Task ID').fill('TASK-1'); await m.getByRole('button', { name: 'Get brief' }).click(); await expect(m.getByLabel('Brief', { exact: true })).toHaveValue(/Rates are reviewed every quarter/); await expect(m.getByLabel('Campaign name')).toHaveValue('Spring rate update');
  await set({ note: 'Shares the note with everyone.' }); await a.getByRole('button', { name: 'Check for changes' }).click(); await expect(a.getByText('Changed, so off')).toBeVisible(); await expect(a.getByText('Shares the note with everyone.')).toBeVisible(); await clean(a); await a.setViewportSize({ width: 390, height: 844 }); await clean(a);
  await a.goto('/admin/settings'); await expect(a.getByText('1 tool to review')).toBeVisible(); await clean(a); await a.setViewportSize({ width: 1440, height: 950 });
  await a.getByRole('link', { name: /Sandbox work tool/ }).click(); await a.getByRole('button', { name: 'Disconnect' }).click(); await clean(a); await a.getByRole('alertdialog').getByRole('button', { name: 'Disconnect it' }).click(); await expect(a.getByText('No tool servers yet.')).toBeVisible();
  await m.reload(); await expect(m.getByLabel('Task ID')).toBeVisible(); await expect(m.getByRole('option', { name: 'Sandbox work tool' })).toHaveCount(0);
});

test('Microsoft and Google can be offered side by side', async ({ browser, as }) => {
  const a = await as('admin'); await a.goto('/admin/sign-in'); await a.getByRole('button', { name: 'Add service' }).click(); const box = a.getByRole('dialog'); await expect(box.getByLabel('Directory (tenant) ID')).toBeVisible(); await clean(a);
  await box.getByRole('button', { name: 'Google', exact: true }).click(); await expect(box.getByLabel('Directory (tenant) ID')).toHaveCount(0); await expect(box.getByText(/Personal Google accounts are always refused/)).toBeVisible(); await box.getByRole('button', { name: 'Microsoft', exact: true }).click();
  await box.getByRole('button', { name: 'Add a practice version' }).click(); await a.getByRole('button', { name: 'Switch on Microsoft' }).click(); await expect(a.getByRole('button', { name: 'Switch off Microsoft' })).toBeVisible();
  await a.getByRole('button', { name: 'Add service' }).click(); await box.getByRole('button', { name: 'Google', exact: true }).click(); await box.getByRole('button', { name: 'Add a practice version' }).click(); await a.getByRole('button', { name: 'Switch on Google' }).click(); await expect(a.getByRole('button', { name: 'Switch off Google' })).toBeVisible(); await clean(a);
  const c = await browser.newContext({ baseURL: WEB }), p = await c.newPage();
  try {
    await p.goto('/login'); await p.getByLabel('Email').fill('viewer@acme.example'); await expect(p.getByRole('button', { name: 'Continue with Microsoft (sandbox)' })).toBeVisible(); await clean(p);
    await p.getByRole('button', { name: 'Continue with Google (sandbox)' }).click(); await p.getByRole('button', { name: /Alex Lindqvist/ }).click(); await p.waitForURL((u) => u.origin === WEB && u.pathname === '/'); await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
  } finally { await c.close(); for (const n of ['Microsoft', 'Google']) { await a.getByRole('button', { name: `Remove ${n}` }).click(); await a.getByRole('alertdialog').getByRole('button', { name: 'Remove it' }).click(); await expect(a.getByRole('button', { name: `Remove ${n}` })).toHaveCount(0); } }
});
test('a reset link sets a new password, and the person can change it themselves', async ({ browser, as }) => {
  const a = await as('admin'), email = 'forgetful@acme.example'; expect((await a.request.post('/api/v1/users', { headers: { origin: WEB }, data: { name: 'Lee Forgetful', email, role: 'viewer', password: 'the first password' } })).status()).toBe(201);
  await a.goto('/admin/people'); await a.getByRole('button', { name: 'Edit Lee Forgetful' }).click(); await a.getByRole('button', { name: 'Make password link' }).click(); const link = (await a.getByRole('dialog').getByText(/set-password#/).textContent())!; await clean(a);
  const c = await browser.newContext({ baseURL: WEB }), p = await c.newPage(); await p.goto(link); await expect(p.getByText(email)).toBeVisible(); await clean(p);
  await p.getByLabel('New password', { exact: true }).fill('orchard velvet bicycle'); await p.getByLabel('New password again').fill('orchard velvet'); await expect(p.getByText('These do not match yet.')).toBeVisible(); await expect(p.getByRole('button', { name: 'Set password' })).toBeDisabled(); await p.getByLabel('New password again').fill('orchard velvet bicycle'); await p.getByRole('button', { name: 'Set password' }).click(); await expect(p.getByRole('heading', { name: 'Your new password is set' })).toBeVisible();
  await p.goto('/help'); await p.goto(link); await expect(p.getByRole('heading', { name: 'This link does not open' })).toBeVisible(); await p.getByRole('link', { name: 'Go to sign in' }).click();
  await p.getByLabel('Email').fill(email); await p.getByLabel('Password').fill('orchard velvet bicycle'); await p.getByRole('button', { name: 'Sign in', exact: true }).click(); await p.waitForURL((u) => u.pathname === '/');
  await p.getByRole('button', { name: /^Your account/ }).click(); await p.getByRole('menuitem', { name: 'Change password' }).click(); await p.getByLabel('Current password').fill('orchard velvet bicycle'); await p.getByLabel('New password', { exact: true }).fill('lantern meadow copper'); await p.getByLabel('New password again').fill('lantern meadow copper'); await clean(p); await p.getByRole('dialog').getByRole('button', { name: 'Change password' }).click(); await expect(p.getByText('Password changed. You are signed out everywhere else.')).toBeVisible(); await c.close();
});
