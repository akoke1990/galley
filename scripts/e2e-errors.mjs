// Prints each failed end-to-end test with its message and line.
import { readFileSync } from 'node:fs';
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const walk = (s) => { for (const x of s.specs ?? []) for (const t of x.tests) for (const r of t.results) if (!['passed', 'skipped'].includes(r.status)) console.log(`## ${x.file}: ${x.title} (line ${r.error?.location?.line})\n${(r.error?.message ?? '').replace(ANSI, '').slice(0, 1200)}`); (s.suites ?? []).forEach(walk); };
JSON.parse(readFileSync(new URL('../e2e/results.json', import.meta.url), 'utf8')).suites.forEach(walk);
