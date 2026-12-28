import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// GALLEY_API=https://galley.yourcompany.com pnpm build   (default: the local API)
const root = dirname(fileURLToPath(import.meta.url)), dist = join(root, 'dist');
const api = new URL(process.env.GALLEY_API ?? 'http://localhost:4710').origin;
const common = { bundle: true, write: false, legalComments: 'none', define: { __API_BASE__: JSON.stringify(api) } };
const [code, ui] = await Promise.all([
  build({ ...common, entryPoints: [join(root, 'src/code.ts')], target: 'es2017', format: 'iife' }),
  build({ ...common, entryPoints: [join(root, 'src/ui.ts')], target: 'es2020', format: 'iife' }),
]);
const js = code.outputFiles[0].text, uiJs = ui.outputFiles[0].text;
for (const [name, text] of [['code.js', js], ['ui', uiJs]]) if (/(?:require\(|from\s*)["'](?:node:|crypto)/.test(text)) throw new Error(`${name} pulls in a Node module, which Figma cannot run.`);

const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
const key = api.startsWith('http://localhost') ? 'devAllowedDomains' : 'allowedDomains';
manifest.networkAccess[key] = [api];
const html = (await readFile(join(root, 'src/ui.html'), 'utf8')).replace('<!-- script -->', () => `<script>${uiJs.replace(/<\/script/gi, '<\\/script')}</script>`);
await mkdir(dist, { recursive: true });
await Promise.all([writeFile(join(dist, 'code.js'), js), writeFile(join(dist, 'ui.html'), html), writeFile(join(dist, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)]);
console.log(`Built for ${api}: code.js ${(js.length / 1024).toFixed(0)} KB, ui.html ${(html.length / 1024).toFixed(0)} KB`);
