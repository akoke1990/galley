import { existsSync, readdirSync, readFileSync } from 'node:fs'; import { dirname, join } from 'node:path'; import { fileURLToPath } from 'node:url';
import { AxeBuilder } from '@axe-core/playwright'; import { expect, test } from './kit.js';
const root = fileURLToPath(new URL('../../', import.meta.url)), dir = join(root, 'docs/guide'), files = readdirSync(dir).filter((f) => f.endsWith('.md')), md = Object.fromEntries(files.map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');
/** Bold words that are emphasis or plain labels, not something to find on screen. The three “Add” buttons are put together in code, and guide-pictures.ts finds them on screen. */
const PLAIN = /[.?!:]$|^(Marketer|Marketing lead, brand reviewer or legal reviewer|Super admin|Viewer|Email|Landing page|Do it by hand|block|Note|Your approval covers all of them|Lock what must never change|Save Changes|See all settings|Signature|Signature defaults|Create new|Add signature|Account|Add color|Add term|Add disclaimer|Signatures|Save|not saved)$/i;

test('every link, picture and button name in the guide is real', () => {
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(join(d, x.name)) : /\.tsx?$/.test(x.name) ? [join(d, x.name)] : []));
  const app = [...walk(join(root, 'apps/web/src')), ...readdirSync(join(root, 'packages')).filter((d) => existsSync(join(root, 'packages', d, 'src'))).flatMap((d) => walk(join(root, 'packages', d, 'src'))), ...walk(join(root, 'apps/api/src'))].map((f) => readFileSync(f, 'utf8')).join('\n').replace(/&apos;|’/g, "'"), wrong: string[] = [];
  for (const [f, text] of Object.entries(md)) {
    for (const [, to] of text.matchAll(/\]\(([^)]+)\)/g)) { if (/^https?:/.test(to!)) continue; const [path = '', hash] = to!.split('#'), at = path ? join(dir, dirname(f), path) : join(dir, f); if (!existsSync(at)) { wrong.push(`${f}: no file ${to}`); continue; } if (hash && !readFileSync(at, 'utf8').split('\n').some((l) => /^#+ /.test(l) && slug(l.replace(/^#+ /, '')) === hash)) wrong.push(`${f}: no heading ${to}`); }
    for (const [, name] of text.matchAll(/\*\*([^*]+)\*\*/g)) if (!PLAIN.test(name!) && !app.includes(name!.replace(/’/g, "'"))) wrong.push(`${f}: “${name}” is not in the app`);
    for (const [, said] of text.matchAll(/\| "([^"]+)" \|/g)) if (!app.includes(said!)) wrong.push(`${f}: the app never says “${said}”`);
  }
  expect(wrong).toEqual([]);
});
test('help opens without signing in, fits a phone and is accessible', async ({ browser }) => {
  const { WEB } = await import('../env.js'), c = await browser.newContext(), p = await c.newPage();
  for (const f of files) { const at = f === 'README.md' ? '/help' : `/help/${f.replace('.md', '')}`; for (const width of [1440, 390]) { await p.setViewportSize({ width, height: 900 }); await p.goto(WEB + at); await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); expect(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), at).toBeLessThanOrEqual(0); const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze(); expect(r.violations.map((v) => `${at} ${width} ${v.id}: ${v.nodes[0]!.target}`)).toEqual([]); }
    for (const i of await p.locator('.guide img').all()) { await i.scrollIntoViewIfNeeded(); await expect.poll(() => i.evaluate((x: HTMLImageElement) => x.naturalWidth), { message: `${at} picture` }).toBeGreaterThan(300); } }
  await c.close();
});
test('search finds the answer to a message, and the menu opens help for this screen', async ({ as }) => {
  const p = await as('marketer'); await p.goto('/reviews'); await expect(p.getByRole('link', { name: /^Help/ })).toHaveAttribute('href', '/help/review');
  await p.goto('/help'); const box = p.getByRole('combobox', { name: 'Search help' }); await box.fill('locked this'); await expect(p.getByRole('option').first()).toBeVisible(); await box.fill('zzqx'); await expect(p.getByText(/^Nothing found/)).toBeVisible();
  await box.fill('suggestions expired'); await p.getByRole('option', { name: /The AI didn/ }).first().waitFor(); await box.press('Enter'); await expect(p).toHaveURL(/\/help\/fix-a-problem#/); await expect(p.getByRole('heading', { level: 1, name: 'Fix a problem' })).toBeVisible();
});
