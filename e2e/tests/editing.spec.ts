import type { Locator, Page } from '@playwright/test'; import { MERGE_TAGS } from '../../apps/web/src/lib/tags.js'; import { WEB } from '../env.js'; import { canvas, expect, saved, test } from './kit.js';

// Words someone typed are the one thing the builder must never lose. Each test takes away the place they were typed in, or changes the campaign under them.
const send = { headers: { origin: WEB } };
/** Put away after each test, so lists in the other suites stay short. */
let made: { p: Page; id: string }[] = [];
const archive = (p: Page, id: string) => p.request.patch(`/api/v1/emails/${id}`, { ...send, data: { archived: true } });
test.afterEach(async () => { for (const { p, id } of made) await archive(p, id); made = []; });
async function library(p: Page, key: string) { const all = (await (await p.request.get('/api/v1/libraries')).json()).data as { id: string; key: string }[]; return (await (await p.request.get(`/api/v1/libraries/${all.find((l) => l.key === key)!.id}`)).json()).data as { templates: { id: string; name: string }[]; segment_sets: { id: string }[] }; }
async function open(p: Page, name: string, template = 'Client invitation', key = 'wealth_management') { const r = await p.request.post('/api/v1/emails', { ...send, data: { name, template_id: (await library(p, key)).templates.find((t) => t.name === template)!.id } }); expect(r.status()).toBe(201); const id = (await r.json()).data.email.id as string; made.push({ p, id }); await p.goto(`/emails/${id}`); await expect(canvas(p).locator('[data-g-mod]').first()).toBeVisible(); return id; }
const read = async (p: Page, id: string) => (await (await p.request.get(`/api/v1/emails/${id}`)).json()).data, words = async (p: Page, id: string) => JSON.stringify((await read(p, id)).doc);
const change = async (p: Page, id: string, ops: unknown[]) => { const r = await p.request.patch(`/api/v1/emails/${id}/content`, { ...send, data: { save_version: (await read(p, id)).save_version, ops } }); expect(r.status()).toBe(200); };
/** The server does its work at once, but its answer waits until the returned function is called. */
async function hold(p: Page, address: RegExp) { let go = () => {}; const gate = new Promise<void>((r) => { go = r; }); await p.route(address, async (r) => { const x = await r.fetch(); await gate; await r.fulfill({ response: x }); }, { times: 1 }); return go; }
const outline = (p: Page) => p.getByRole('complementary', { name: 'Sections' }), side = (p: Page) => p.getByRole('complementary', { name: 'Details' }), state = (p: Page, s: RegExp) => expect(p.getByRole('status').filter({ hasText: s })).toBeVisible();
/** The text part on the page that holds some words now, found again later by its number, whatever it says then. */
const partWith = async (p: Page, text: string) => canvas(p).locator(`[data-g-el="${await canvas(p).locator('[data-g-el]').filter({ hasText: text }).last().getAttribute('data-g-el')}"]`);
const rewrite = async (p: Page, text: string) => { await p.keyboard.press('ControlOrMeta+A'); await p.keyboard.type(text); };

test('a save that answers late leaves the text being typed on the page alone', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'Late on the page'), head = await partWith(p, 'A plan for what comes next'), intro = await partWith(p, 'Meet with your advisor');
  const go = await hold(p, /\/content$/); await head.dblclick(); await rewrite(p, 'The first edit'); await p.keyboard.press('ControlOrMeta+Enter'); await intro.dblclick(); await rewrite(p, 'The second edit');
  const drawn = p.waitForResponse((r) => /\/html\?annotate/.test(r.url())); go(); await drawn; await p.waitForTimeout(900); await expect(intro).toHaveAttribute('contenteditable', 'true'); await p.keyboard.type(' goes on'); await expect(intro).toHaveText('The second edit goes on');
  await saved(p, () => p.keyboard.press('ControlOrMeta+Enter')); expect(await words(p, id)).toMatch(/The first edit.*The second edit goes on/); await expect(head).toHaveText('The first edit'); await expect(intro).toHaveText('The second edit goes on');
});
test('a field keeps what is typed in it while a save, an undo or a suggestion answers', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'Late in a field'), subject = p.getByLabel('Subject line'), preheader = p.getByLabel('Preheader');
  let go = await hold(p, /\/content$/); await subject.fill('Alpha'); await subject.press('Enter'); await subject.fill('Alpha and more'); go(); await expect(p.getByText('Not saved yet')).toBeVisible(); await expect(subject).toHaveValue('Alpha and more'); await saved(p, () => subject.press('Enter'));
  go = await hold(p, /\/restore$/); await p.getByRole('button', { name: 'Undo' }).click(); await preheader.fill('Typed during the undo'); go(); await expect(subject).toHaveValue('Alpha'); await expect(preheader).toHaveValue('Typed during the undo'); await saved(p, () => preheader.press('Enter'));
  go = await hold(p, /\/ai\/propose$/); const ask = p.getByRole('form', { name: 'Ask Galley' }).getByRole('textbox'); await ask.fill('Make the headline shorter'); await ask.press('Enter'); await subject.fill('Typed before the answer'); go(); await expect(p.getByText('What you typed in Subject line is kept')).toBeVisible(); await saved(p, () => p.getByRole('button', { name: 'Discard' }).click());
  expect((await read(p, id)).doc.settings).toMatchObject({ subject: 'Typed before the answer', preheader: 'Typed during the undo' });
});
test('leaving the text in any way saves it', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'Leaving'), intro = await partWith(p, 'Meet with your advisor');
  await intro.dblclick(); await rewrite(p, 'Left with the link box open'); await p.getByRole('toolbar', { name: 'Text formatting' }).getByRole('button', { name: 'Link', exact: true }).click(); await expect(p.getByRole('region', { name: 'Insert link' })).toBeVisible(); await saved(p, () => outline(p).getByRole('button', { name: /^Checklist/ }).first().click()); await expect(p.getByRole('region', { name: 'Insert link' })).toHaveCount(0); expect(await words(p, id)).toContain('Left with the link box open');
  await outline(p).getByRole('button', { name: 'Email settings' }).click(); await p.getByLabel('Subject line').fill('Left for another section'); await saved(p, () => outline(p).getByRole('button', { name: /^Checklist/ }).first().click()); expect((await read(p, id)).doc.settings.subject).toBe('Left for another section');
  await p.getByRole('link', { name: 'History' }).click(); await expect(p.getByRole('heading', { name: 'Versions' })).toBeVisible(); await p.getByRole('navigation', { name: 'Campaign' }).getByRole('link', { name: /Build/ }).click(); await intro.dblclick(); await rewrite(p, 'Left with the Back button'); await saved(p, () => p.goBack()); expect(await words(p, id)).toContain('Left with the Back button');
});
test('two quick edits to one table are both saved', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'Quick table', 'Service update', 'retail_banking'); if (!(await read(p, id)).doc.modules.some((m: { key: string }) => m.key === 'rate_table')) { await change(p, id, [{ op: 'add_module', key: 'rate_table' }]); await p.reload(); }
  await outline(p).getByRole('button', { name: /^Rate table/ }).first().click(); await side(p).getByRole('heading', { name: 'Contents' }).locator('xpath=following-sibling::*[1]').getByRole('button').nth(1).click(); const cell = (n: number) => side(p).getByRole('table').getByRole('textbox', { name: /^Row 1,/ }).nth(n);
  const go = await hold(p, /\/content$/); await cell(0).fill('Kilo'); await cell(1).fill('Lima'); await cell(2).focus(); go(); await expect.poll(() => words(p, id)).toMatch(/"Kilo","Lima"/); await state(p, /^Saved$/); await expect(cell(0)).toHaveValue('Kilo');
});
test('words a rule turns down stay, with the reason, until they are changed or put back', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'Turned down'), head = await partWith(p, 'A plan for what comes next'), show = p.getByRole('button', { name: 'Show it' });
  await head.dblclick(); await rewrite(p, 'Guaranteed returns for you'); await p.keyboard.press('ControlOrMeta+Enter'); await expect(p.getByRole('alert').filter({ hasText: 'Not saved: this breaks a brand rule' })).toBeVisible(); await state(p, /^Not saved$/); await expect(head).toHaveText('Guaranteed returns for you');
  // They wait while something else is saved, and from any other part of the campaign one line says where they are.
  await outline(p).getByRole('button', { name: 'Email settings' }).click(); const line = p.getByLabel('Subject line'); await line.fill('Saved beside it'); const done = p.waitForResponse((r) => /\/content$/.test(r.url())); await line.press('Enter'); expect((await done).status()).toBe(200); await expect(p.getByText('Not saved in Hero with image, Headline')).toBeVisible(); await expect(head).toHaveText('Guaranteed returns for you'); await expect(outline(p).getByRole('button', { name: /^Hero with image.*not saved/ })).toBeVisible();
  // Leaving the campaign and coming back finds them too.
  await p.getByRole('link', { name: 'History' }).click(); await p.getByRole('navigation', { name: 'Campaign' }).getByRole('link', { name: /Build/ }).click(); await show.click(); await expect(side(p).getByRole('textbox', { name: 'Text', exact: true })).toHaveText('Guaranteed returns for you');
  // Changing them is one way out. Putting the saved text back is the other.
  await head.dblclick(); await rewrite(p, 'A promise of returns'); await saved(p, () => p.keyboard.press('ControlOrMeta+Enter')); expect(await words(p, id)).toContain('A promise of returns'); await head.dblclick(); await rewrite(p, 'Guaranteed returns again'); await p.keyboard.press('ControlOrMeta+Enter'); await side(p).getByRole('button', { name: 'Put the saved text back' }).click(); await expect(head).toHaveText('A promise of returns'); await state(p, /^Saved$/);
});
test('words written for one audience never show up in another', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'For one audience'), hero = (await read(p, id)).doc.modules.find((m: { name: string }) => m.name === 'Hero with image').id; await change(p, id, [{ op: 'apply_segment_set', moduleId: hero, segmentSetId: (await library(p, 'wealth_management')).segment_sets[0]!.id, segments: [] }]); await p.reload();
  const pick = async (n: string) => { await p.getByRole('combobox', { name: 'Audience' }).click(); await p.getByRole('option', { name: n, exact: true }).click(); }, head = await partWith(p, 'A plan for what comes next'); await pick('High Net Worth'); await expect(p.getByRole('combobox', { name: 'Audience' })).toContainText('High Net Worth'); await head.dblclick(); await rewrite(p, 'Guaranteed returns for some'); await p.keyboard.press('ControlOrMeta+Enter'); await state(p, /^Not saved$/);
  await pick('Mass Affluent'); await expect(head).toHaveText('A plan for what comes next'); await expect(p.getByText('Not saved in Hero with image, Headline for High Net Worth')).toBeVisible(); await p.getByRole('button', { name: 'Show it' }).click(); await expect(p.getByRole('combobox', { name: 'Audience' })).toContainText('High Net Worth'); await expect(head).toHaveText('Guaranteed returns for some');
});
test('two people can type in one campaign, and are asked only when they changed the same text', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'Two people'), subject = p.getByLabel('Subject line'); await change(p, id, [{ op: 'update_settings', title: 'Their title' }]);
  await saved(p, async () => { await subject.fill('My subject'); await subject.press('Enter'); }); await expect(p.getByLabel('Title')).toHaveValue('Their title'); expect((await read(p, id)).doc.settings).toMatchObject({ title: 'Their title', subject: 'My subject' });
  await change(p, id, [{ op: 'update_settings', subject: 'Their subject' }]); await subject.fill('My better subject'); await subject.press('Enter'); await expect(p.getByText('Saved now: “Their subject”')).toBeVisible(); expect((await read(p, id)).doc.settings.subject).toBe('Their subject'); await saved(p, () => p.getByRole('button', { name: 'Save mine on top' }).click()); expect((await read(p, id)).doc.settings.subject).toBe('My better subject');
});
test('words wait when there is no connection, and one press saves them', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'No connection'), subject = p.getByLabel('Subject line'); await p.route(/\/content$/, (r) => r.abort()); await subject.fill('Still here'); await subject.press('Enter'); await expect(p.getByText('Your words are still here.')).toBeVisible(); await state(p, /^Not saved$/); await expect(subject).toHaveValue('Still here');
  await p.unroute(/\/content$/); await saved(p, () => p.getByRole('button', { name: 'Try again' }).click()); expect((await read(p, id)).doc.settings.subject).toBe('Still here');
});
test('the merge tag menu works from the keyboard and offers only tags that turn into something', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'Merge tags'); await (await partWith(p, 'Meet with your advisor')).click(); const box = side(p).getByRole('textbox', { name: 'Text', exact: true }), button = side(p).getByRole('button', { name: 'Insert merge tag' }), menu = p.getByRole('menu', { name: 'Insert merge tag' }), item = (n: string) => menu.getByRole('menuitem', { name: n, exact: true });
  await box.click(); await rewrite(p, 'Tags:'); await button.focus(); await p.keyboard.press('Enter'); await expect(item('First name')).toBeFocused(); await p.keyboard.press('End'); await expect(item('View in browser')).toBeFocused(); await p.keyboard.press('Escape'); await expect(menu).toHaveCount(0); await expect(button).toBeFocused();
  for (let i = 0; i < 6; i++) { await button.focus(); await p.keyboard.press('Enter'); await expect(item('First name')).toBeFocused(); for (let n = 0; n < i; n++) await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await expect(box).toBeFocused(); await p.keyboard.type(' '); }
  await saved(p, () => p.getByRole('heading', { level: 1 }).click()); const html = await (await p.request.get(`/api/v1/emails/${id}/html`)).text();
  // The preview fills every detail with a sample person's. A tag nobody knows would show its own name or its fallback.
  await expect(canvas(p).getByText(/Tags:\s*Jordan Rivera Sam Okafor Boston Unsubscribe View in browser/)).toBeVisible(); for (const t of MERGE_TAGS) expect(await words(p, id)).toContain(t.tag); expect(html).toMatch(/href="[^"]*\/unsubscribe"[^>]*>Unsubscribe/); expect(html).toMatch(/href="[^"]*\/view_in_browser"[^>]*>View in browser/); expect(html).not.toContain('{{');
});

test('a message never covers the bar that holds the next step', async ({ as }) => {
  const fail = (p: Page, url: RegExp) => p.route(url, (r) => (r.request().method() === 'GET' ? r.fallback() : r.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Try again in a minute.' } } })));
  const clear = async (p: Page, bar: Locator) => { const said = p.getByRole('region', { name: 'Messages' }).getByRole('group').filter({ hasText: 'Try again in a minute.' }); await expect(said).toBeVisible(); await expect.poll(async () => { const m = (await said.boundingBox())!; return (await bar.boundingBox())!.y - (m.y + m.height); }).toBeGreaterThan(0); };
  const b = await as('brand'), save = b.getByRole('button', { name: 'Save Brand Book' }); await b.goto('/admin/brand'); await expect(save).toBeDisabled(); await fail(b, /brand-books?\//); await b.getByRole('textbox', { name: /name/i }).first().fill('Cobalt two'); await save.click(); await clear(b, save); await b.close();
  const p = await as('marketer'); await p.setViewportSize({ width: 390, height: 844 }); await open(p, 'Room for messages'); await fail(p, /\/emails\/[0-9a-f]+\//); await p.getByRole('button', { name: 'Run checks' }).first().click(); await clear(p, p.locator('[data-over-page]').first());
});

// Guest links: a signature passed on to someone outside, and what the link says before, during and after.
/** A campaign waiting for its sign-offs. */
async function inReview(p: Page, name: string) { const t = (await library(p, 'wealth_management')).templates.find((x) => x.name === 'Client invitation')!, r = await p.request.post('/api/v1/emails', { ...send, data: { name, template_id: t.id, settings: { title: 'Year end', subject: 'Plan ahead this winter', preheader: 'A short review with your advisor.' }, tracking: { utm_campaign: 'guests' } } }), { email } = (await r.json()).data; expect((await p.request.post(`/api/v1/emails/${email.id}/review`, { ...send, data: { save_version: email.save_version } })).status()).toBe(200); made.push({ p, id: email.id }); return email.id as string; }
const approve = async (p: Page, id: string) => expect((await p.request.post(`/api/v1/emails/${id}/review/decision`, { ...send, data: { decision: 'approved', content_hash: (await read(p, id)).content_hash } })).status()).toBe(200);
const guestLinks = async (p: Page, id: string) => { await p.goto(`/emails/${id}/review`); await p.locator('summary', { hasText: 'Guest links' }).click(); await expect(p.getByLabel('Their name')).toBeVisible(); };
test('a guest signs one step, once, for the reviewer who asked them', async ({ as, browser }) => {
  const author = await as('marketer'), lead = await as('lead'), brand = await as('reviewer'), id = await inReview(author, 'Signed by a guest'), signing = (p: Page) => p.getByRole('radio', { name: /sign Brand for you/ });
  await author.request.post(`/api/v1/emails/${id}/comments`, { ...send, data: { body: 'Only for the team' } });
  // Nobody can pass on a signature that is not theirs to give now.
  await guestLinks(author, id); await expect(author.getByRole('radio')).toHaveCount(2); await expect(author.getByText(/sign for you/)).toHaveCount(0);
  await guestLinks(brand, id); await expect(signing(brand)).toHaveCount(0); await expect(brand.getByText('When it is your turn to sign, you can let a guest sign for you here.')).toBeVisible();
  await approve(lead, id); await guestLinks(brand, id); await brand.getByLabel('Their name').fill('Priya Shah'); await brand.getByLabel('Their email').fill('priya@outside.example'); await signing(brand).check();
  await expect(brand.getByText('You are handing over your decision')).toBeVisible(); await expect(brand.getByText(/Priya Shah can approve version \d+ or ask for changes, once\./)).toBeVisible();
  await brand.getByRole('button', { name: 'Create signing link' }).click(); const url = await brand.getByRole('textbox', { name: 'Link for Priya Shah' }).inputValue(); await expect(brand.getByText(/^Can sign Brand for /)).toBeVisible();

  const outside = await browser.newContext({ viewport: { width: 1440, height: 950 } }), g = await outside.newPage(); await g.goto(url); const host = (await (await brand.request.get('/api/v1/me')).json()).data.name as string;
  await expect(g.getByRole('heading', { name: 'Your turn to sign' })).toBeVisible(); await expect(g.getByText(`You are giving the Brand sign-off for ${host}.`)).toBeVisible(); await expect(g.getByText('Only for the team')).toHaveCount(0);
  await canvas(g, 'Proof').locator('h1').click(); await expect(g.getByLabel('About')).toContainText('Headline'); await g.getByLabel('Add a note').fill('Name the fee here.'); await g.getByRole('button', { name: 'Send note' }).click(); await expect(g.getByText('You on Hero with image, Headline')).toBeVisible(); await expect(g.getByLabel('Add a note')).toHaveValue('');
  const no = g.getByRole('button', { name: 'Request changes' }); await expect(no).toBeDisabled(); await g.getByRole('button', { name: 'Approve' }).click(); await expect(g.getByRole('heading', { name: 'You approved this' })).toBeVisible(); await expect(no).toHaveCount(0);
  await g.reload(); await expect(g.getByRole('heading', { name: 'You approved this' })).toBeVisible(); await expect(g.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  await guestLinks(brand, id); await expect(brand.getByText(`Decided Brand for ${host} on`)).toBeVisible(); await expect(signing(brand)).toHaveCount(0); await expect(brand.getByText('Name the fee here.')).toBeVisible();
  await brand.getByRole('button', { name: 'Cancel the link for Priya Shah' }).click(); await expect(brand.getByText('Priya Shah’s link no longer works.')).toBeVisible(); await g.reload(); await expect(g.getByRole('heading', { name: 'This link no longer works' })).toBeVisible(); await outside.close();
});
test('a guest is told why a link cannot sign, and can still leave notes', async ({ as, browser }) => {
  const author = await as('marketer'), lead = await as('lead'), brand = await as('reviewer'), id = await inReview(author, 'Not theirs to sign'), link = async (p: Page, more: object) => (await (await p.request.post(`/api/v1/emails/${id}/external-review`, { ...send, data: { reviewer_name: 'Priya Shah', reviewer_email: 'priya@outside.example', ...more } })).json()).data.review_url as string;
  const signs = await link(brand, { can_approve: true, stage_key: 'brand' }), looks = await link(author, { can_comment: false }), phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), g = await phone.newPage(), title = (name: string) => expect(g.getByRole('heading', { name })).toBeVisible();
  await g.goto(looks); await title('This is for you to read'); await expect(g.getByLabel('Add a note')).toHaveCount(0);
  await g.goto(signs); await title('Not your turn yet'); await expect(g.getByText('Marketing lead signs before Brand.')).toBeVisible(); await g.getByRole('button', { name: 'Add a note' }).tap(); await expect(g.getByLabel('Add a note')).toBeFocused();
  await approve(lead, id); await g.reload(); await title('Your turn to sign'); expect(await g.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  // A change while the page is open: the answer is refused, and the page says why instead of asking again.
  await change(author, id, [{ op: 'update_settings', preheader: 'An hour with your advisor.' }]); await g.getByRole('button', { name: 'Approve' }).click(); await title('This link can no longer sign'); await expect(g.getByRole('button', { name: 'Approve' })).toHaveCount(0); await expect(g.getByLabel('Add a note')).toBeVisible();
  await phone.close();
});
test('a translation keeps the words people wrote, and the original is never written to', async ({ as }) => {
  const p = await as('marketer'), id = await open(p, 'Two languages'), before = await read(p, id); await p.goto(`/emails/${id}/translations`); await expect(p.getByRole('button', { name: 'Suggest translations' })).toHaveCount(0); await p.getByLabel('German (Germany)').check(); await p.getByRole('button', { name: 'Create translation' }).click(); await p.getByRole('link', { name: 'German (Germany)' }).click();
  await p.getByRole('button', { name: 'Hero with image / Headline' }).click(); await expect(p).toHaveURL(/\/emails\/[0-9a-f]{32}$/); const de = p.url().split('/').pop()!; made.push({ p, id: de }); await (await partWith(p, 'A plan for what comes next')).dblclick(); await rewrite(p, 'Ein Plan für das neue Jahr'); await saved(p, () => p.keyboard.press('ControlOrMeta+Enter'));
  await p.getByRole('link', { name: 'What is left to translate' }).click(); await p.getByRole('button', { name: 'Suggest translations' }).click(); const list = p.getByRole('region', { name: 'Suggested translations' }); await expect(list.getByRole('checkbox', { name: 'Hero with image / Headline' })).not.toBeChecked(); await expect(list.getByRole('checkbox', { name: 'Hero with image / Introduction' })).toBeChecked();
  await list.getByRole('button', { name: /^Save \d+ translations$/ }).click(); await expect(p.getByRole('heading', { name: 'Everything is translated' })).toBeVisible(); expect(await words(p, de)).toContain('Ein Plan für das neue Jahr'); expect(await read(p, id)).toMatchObject({ content_hash: before.content_hash, save_version: before.save_version });
  // The original changes in two places. One was translated and stays, with a reminder.
  const { doc } = await read(p, id), hero = doc.modules.find((m: { key: string }) => m.key === 'hero_image').id as number; await change(p, id, [{ op: 'update_element', moduleId: hero, elementId: 2, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'Look ahead with us' }] }] } }]);
  await p.reload(); await p.getByRole('button', { name: 'Match the original' }).click(); await expect(p.getByRole('heading', { name: 'Read these again' })).toBeVisible(); await expect(p.getByRole('button', { name: 'Hero with image / Headline' })).toBeVisible(); expect(await words(p, de)).toContain('Ein Plan für das neue Jahr');
});
