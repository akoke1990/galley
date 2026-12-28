import { strToU8, zipSync } from 'fflate';
import type { CompiledVariant } from './compile.js';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'default';
/** One HTML file per audience, so nothing depends on a platform to branch. Dates are fixed so output is reproducible. */
export function toZip(name: string, variants: CompiledVariant[], text: string, manifest: object, assets: Record<string, Uint8Array> = {}): Uint8Array {
  const files: Record<string, Uint8Array> = { 'manifest.json': strToU8(JSON.stringify({ name, variants: variants.map((v) => ({ label: v.label, rules: v.rules, file: `${slug(v.label)}.html` })), ...manifest }, null, 2)), 'plain-text.txt': strToU8(text) };
  for (const v of variants) files[`${slug(v.label)}.html`] = strToU8(v.html);
  for (const [k, b] of Object.entries(assets)) files[`images/${k}`] = b;
  return zipSync(files, { mtime: new Date('2020-01-01T12:00:00Z') });
}
const b64 = (s: string) => Buffer.from(s).toString('base64').replace(/(.{76})/g, '$1\r\n');
const header = (s: string) => s.replace(/[\r\n]+/g, ' ');
const word = (s: string) => (/^[\x20-\x7E]*$/.test(s) ? header(s) : `=?UTF-8?B?${Buffer.from(header(s)).toString('base64')}?=`);
/** An unsent draft that opens in Outlook and Apple Mail. */
export function toEml(o: { subject: string; html: string; text: string; from: string }): string {
  const B = 'galley-boundary-7f3a';
  return [`From: ${header(o.from)}`, `Subject: ${word(o.subject)}`, 'X-Unsent: 1', 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${B}"`, '', `--${B}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(o.text), `--${B}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(o.html), `--${B}--`, ''].join('\r\n');
}
