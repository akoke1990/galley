import { strToU8, zipSync } from 'fflate';
import type { CompiledVariant } from './compile.js';
import { esc } from './text.js';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'default';
const FIXED_MTIME = new Date('2020-01-01T12:00:00Z');

/** One HTML file per audience, so nothing depends on a platform to branch. Dates are fixed so output is reproducible. */
export function toZip(name: string, variants: CompiledVariant[], text: string, manifest: object, assets: Record<string, Uint8Array> = {}): Uint8Array {
  const files: Record<string, Uint8Array> = { 'manifest.json': strToU8(JSON.stringify({ name, variants: variants.map((v) => ({ label: v.label, rules: v.rules, file: `${slug(v.label)}.html` })), ...manifest }, null, 2)), 'plain-text.txt': strToU8(text) };
  for (const v of variants) files[`${slug(v.label)}.html`] = strToU8(v.html);
  for (const [k, b] of Object.entries(assets)) files[`images/${k}`] = b;
  return zipSync(files, { mtime: FIXED_MTIME });
}

const b64 = (s: string) => Buffer.from(s).toString('base64').replace(/(.{76})/g, '$1\r\n');
const header = (s: string) => s.replace(/[\r\n]+/g, ' ');
const word = (s: string) => (/^[\x20-\x7E]*$/.test(s) ? header(s) : `=?UTF-8?B?${Buffer.from(header(s)).toString('base64')}?=`);

/** An unsent draft that opens in Outlook and Apple Mail. */
export function toEml(o: { subject: string; html: string; text: string; from: string; to?: string }): string {
  const B = 'galley-boundary-7f3a';
  const headers = [`From: ${header(o.from)}`, ...(o.to ? [`To: ${header(o.to)}`] : []), `Subject: ${word(o.subject)}`, 'X-Unsent: 1', 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${B}"`];
  return [...headers, '', `--${B}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(o.text), `--${B}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(o.html), `--${B}--`, ''].join('\r\n');
}

// ---------- Approval record ----------
/** Who approved one exact version, and what the checks found at that moment. The API fills this in and seals it. */
export interface EvidenceRecord {
  schemaVersion: string; issuedAt: string; workspace: { id: string; name: string };
  document: { id: string; name: string; channel: string; lang: string; version: number; contentHash: string; outputHash: string };
  approval: { reviewId: string; requestedBy: string | null; requestedAt: string; stages: { stage: string; name: string | null; /** Set for a guest: who sent them the link. */ invitedBy: string | null; at: string; note: string | null }[] };
  /** Only checks that ran. An empty `findings` means it looked and found nothing. */
  checks: { checkedAt: string; versions: string[]; rules: { rule: string; looksFor: string; wcag: string | null; blocks: boolean; findings: { message: string; where: string | null; versions: string[] }[] }[] };
  auditLog: { entries: number; head: string };
  deployments: { platform: string; sandbox: boolean; externalId: string | null; at: string; readBack: boolean }[];
  files: { name: string; sha256: string }[];
}

const RECORD_CSS = `*{box-sizing:border-box}
@page{margin:0.5in}
body{margin:0;padding:32px;background:#fff;color:#0f172a;font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Helvetica Neue",Arial,sans-serif}
main{max-width:720px;margin:0 auto}
h1{font-size:23px;line-height:1.2;margin:2px 0 4px;overflow-wrap:anywhere}
h2{font-size:14px;margin:0 0 6px}
section{margin:20px 0 0}
p{margin:0 0 6px}
.soft{color:#475569}
.kind{font-weight:600;color:#475569}
dl{display:grid;grid-template-columns:130px minmax(0,1fr);gap:3px 12px;margin:0}
dt{color:#475569}
dd{margin:0;overflow-wrap:anywhere}
code{font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;word-break:break-all}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;vertical-align:top;padding:5px 10px 5px 0;border-bottom:1px solid #e2e8f0;overflow-wrap:break-word}
th{white-space:nowrap;color:#475569;font-weight:600;border-bottom-color:#94a3b8}
tr{break-inside:avoid}
ul{margin:0;padding-left:16px}
footer{margin-top:22px;padding-top:10px;border-top:1px solid #94a3b8;color:#475569;break-inside:avoid}
@media print{body{padding:0}main{max-width:none}}`;
const KIND: Record<string, string> = { email: 'Email', landing_page: 'Landing page', signature: 'Email signature' };
const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A page people can read and print. It says it is a copy: the sealed record is evidence.json. */
export function renderApprovalRecordHtml(r: Omit<EvidenceRecord, 'files'>): string {
  const found = r.checks.rules.filter((x) => x.findings.length), kind = KIND[r.document.channel] ?? r.document.channel, guests = r.approval.stages.some((x) => x.invitedBy);
  const signer = (x: EvidenceRecord['approval']['stages'][number]) => `${esc(x.name ?? 'Unknown')}${x.invitedBy ? `<br><span class="soft">Guest, invited by ${esc(x.invitedBy)}</span>` : ''}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Approval record: ${esc(r.document.name)}</title>
<style>${RECORD_CSS}</style>
</head>
<body>
<main>
<p class="kind">Approval record</p>
<h1>${esc(r.document.name)}</h1>
<p class="soft">Issued by Galley for ${esc(r.workspace.name)} on ${utc(r.issuedAt)}</p>

<section>
<h2>What was approved</h2>
<dl>
<dt>Type</dt><dd>${esc(kind)}, ${esc(r.document.lang)}</dd>
<dt>Version</dt><dd>${r.document.version}</dd>
<dt>Content SHA-256</dt><dd><code>${esc(r.document.contentHash)}</code></dd>
<dt>Output SHA-256</dt><dd><code>${esc(r.document.outputHash)}</code></dd>
</dl>
</section>

<section>
<h2>Who approved it</h2>
<p class="soft">${r.approval.requestedBy ? `${esc(r.approval.requestedBy)} asked for review` : 'Review was asked for'} on ${utc(r.approval.requestedAt)}. These people approved this exact version.</p>
<table>
<thead><tr><th>Stage</th><th>Approved by</th><th>When</th><th>Note</th></tr></thead>
<tbody>${r.approval.stages.map((x) => `<tr><td>${esc(x.stage)}</td><td>${signer(x)}</td><td>${utc(x.at)}</td><td>${x.note ? esc(x.note) : '<span class="soft">None</span>'}</td></tr>`).join('')}</tbody>
</table>
${guests ? '<p class="soft" style="margin-top:6px">A guest has no Galley account. The person who invited them gave their name, and Galley didn’t check it.</p>' : ''}
</section>

<section>
<h2>What the automated checks found</h2>
<p>Galley ran ${plural(r.checks.rules.length, 'check')} on ${plural(r.checks.versions.length, 'version')} (${r.checks.versions.map(esc).join(', ')}) on ${utc(r.checks.checkedAt)}. ${found.length ? `None of them blocked release, and ${plural(found.length, 'check')} left something to look at` : 'They found no problems'}.</p>
<table>
<thead><tr><th>Checked</th><th>Problems found</th></tr></thead>
<tbody>${[...found, ...r.checks.rules.filter((x) => !x.findings.length)].map((x) => `<tr><td>${esc(x.looksFor)}${x.wcag ? ` <span class="soft">(part of WCAG ${esc(x.wcag)})</span>` : ''}</td><td>${x.findings.length ? `<ul>${x.findings.map((f) => `<li>${esc(f.message)}${f.where ? ` <span class="soft">${esc(f.where)}</span>` : ''}</li>`).join('')}</ul>` : '<span class="soft">None</span>'}</td></tr>`).join('')}</tbody>
</table>
<p class="soft" style="margin-top:6px">Automated checks catch some accessibility problems, not all of them. This list doesn’t show that the ${esc(kind.toLowerCase())} meets WCAG.</p>
</section>

<section>
<h2>Where Galley put it</h2>
${r.deployments.length ? `<table>
<thead><tr><th>Platform</th><th>When</th><th>Draft ID there</th><th>Read back</th></tr></thead>
<tbody>${r.deployments.map((x) => `<tr><td>${esc(x.platform)}${x.sandbox ? '<br><span class="soft">Practice stand-in, not the real service</span>' : ''}</td><td>${utc(x.at)}</td><td>${x.externalId ? `<code>${esc(x.externalId)}</code>` : ''}</td><td>${x.readBack ? 'Every approved word was there' : 'Not confirmed'}</td></tr>`).join('')}</tbody>
</table>
<p class="soft" style="margin-top:6px">Galley makes drafts. It doesn’t send them and doesn’t know whether they were sent.</p>` : '<p class="soft">Galley hadn’t made a draft anywhere when it issued this record.</p>'}
</section>

<section>
<h2>Audit log</h2>
<p>Galley recomputed the audit log before issuing this record: ${plural(r.auditLog.entries, 'entry', 'entries')}, with no breaks. The last one was:</p>
<code>${esc(r.auditLog.head)}</code>
</section>

<footer>This page is a readable copy, and a copy can be changed. The sealed record is evidence.json in the ZIP that Galley makes. To check one, open the ${esc(kind.toLowerCase())} in Galley, go to Release and use “Check a record”. The files in as-reviewed are what reviewers saw, with sample names filled in, so don’t send them.</footer>
</main>
</body>
</html>
`;
}

/** The sealed record with the files it lists. */
export function buildEvidenceZip(sealed: EvidenceRecord & { seal: string }, files: { name: string; body: Uint8Array | string }[]): Uint8Array {
  return zipSync({ 'evidence.json': strToU8(`${JSON.stringify(sealed, null, 2)}\n`), ...Object.fromEntries(files.map((f) => [f.name, typeof f.body === 'string' ? strToU8(f.body) : f.body])) }, { mtime: FIXED_MTIME });
}
