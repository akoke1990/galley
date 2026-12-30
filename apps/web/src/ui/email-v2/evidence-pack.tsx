'use client';
import { useState } from 'react';
import { strFromU8, unzipSync } from 'fflate';
import { post } from '@/lib/api';
import { covers, when } from '@/lib/doc';
import { Button, FilePick, Note, Panel, useAction } from '../kit';
import { useSpace } from '../workspace';

interface Signed { stage: string; name: string | null; invitedBy: string | null }
interface Genuine { genuine: true; current: boolean | null; logMatches: boolean; record: { issuedAt: string; document: { name: string; version: number }; approval: { stages: Signed[] } }; files: { name: string; result: 'matches' | 'changed' | 'not_in_record' | 'not_given' }[] }
type Answer = { genuine: false; reason: string } | Genuine;

const NOT_ONE = 'That isn’t an approval record. Choose the ZIP you got from Galley, or the evidence.json inside it.', MAX = 60_000_000;
const print = async (b: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b.slice())), (x) => x.toString(16).padStart(2, '0')).join('');
const json = (s: string): unknown => { try { return JSON.parse(s); } catch { throw new Error(NOT_ONE); } };

/** Opens the file here. Only the record itself and the fingerprints of the files beside it are sent. */
async function open(file: File): Promise<{ record: unknown; files: { name: string; sha256: string }[] }> {
  if (file.size > MAX) throw new Error(NOT_ONE);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return { record: json(strFromU8(bytes)), files: [] };
  const seen = new Set<string>();
  let all: Record<string, Uint8Array>;
  try {
    all = unzipSync(bytes, { filter: (f) => {
      if (f.name.endsWith('/') || /(^|\/)(__MACOSX\/|\.DS_Store$)/.test(f.name)) return false;
      // Two files with one name would open differently in different programs.
      if (seen.has(f.name) || f.originalSize > MAX) throw new Error(NOT_ONE);
      seen.add(f.name); return true;
    } });
  } catch { throw new Error(NOT_ONE); }
  // Zipping the folder again puts everything one level down.
  const at = Object.keys(all).filter((x) => /(^|\/)evidence\.json$/.test(x)).sort((a, b) => a.length - b.length)[0];
  if (!at) throw new Error(NOT_ONE);
  const top = at.slice(0, -'evidence.json'.length), rest = Object.entries(all).filter(([x]) => x !== at);
  // Browsers only offer this over https and on this computer. Without it, the answer says the files weren't checked.
  return { record: json(strFromU8(all[at]!)), files: crypto.subtle ? await Promise.all(rest.map(async ([x, b]) => ({ name: x.startsWith(top) ? x.slice(top.length) : x, sha256: await print(b) }))) : [] };
}

/** The approval record of this version, and a way to check one that someone was given. */
export function EvidencePackPanel() {
  const { email } = useSpace(), { busy, run } = useAction(), [refused, setRefused] = useState(''), [answer, setAnswer] = useState<{ file: string; is: Answer } | null>(null);
  const live = (email.status === 'approved' || email.status === 'deployed') && email.review?.status === 'approved' && covers(email);
  const save = (format: 'zip' | 'pdf') => void run(format, async () => {
    setRefused('');
    const r = await fetch(`/api/v1/emails/${email.id}/evidence?format=${format}`);
    if (!r.ok) { const why = (await r.json().catch(() => null)) as { error?: { message?: string } } | null; setRefused(why?.error?.message ?? 'Something went wrong. Try again.'); return; }
    const a = document.createElement('a'), url = URL.createObjectURL(await r.blob());
    a.href = url; a.download = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? `approval-record.${format}`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
  return <Panel title="Approval record"><div className="space-y-4">
    {live ? <><p className="text-sm text-soft">Who approved this version, what the automated checks found, and the pages reviewers saw. Download it when you release: a later change to the Brand Book or the library’s rules, or an update to Galley, can stop it issuing one.</p>
      <div className="flex flex-wrap gap-2"><Button busy={busy === 'zip'} onClick={() => save('zip')}>Download record (ZIP)</Button><Button busy={busy === 'pdf'} onClick={() => save('pdf')}>PDF only</Button></div></>
      : <p className="text-sm text-soft">Available once every stage has approved this version.</p>}
    {refused && <Note tone="stop" role="alert">{refused}</Note>}
    <div className="space-y-3 border-t border-line pt-4"><p className="text-sm text-soft">Were you given a record? Check that this workspace issued it and nobody changed it.</p>
      <FilePick label="Check a record" text="Check a record" icon="file" accept=".zip,.json" file={answer?.file} busy={busy === 'check'} onPick={(f) => { if (f) void run('check', async () => { setAnswer(null); setAnswer({ file: f.name, is: await post<Answer>('/v1/evidence/check', await open(f)) }); }); }} />
      {answer && (answer.is.genuine ? <Genuine is={answer.is} /> : <Note tone="stop" role="alert">{answer.is.reason}</Note>)}</div>
  </div></Panel>;
}

function Genuine({ is }: { is: Genuine }) {
  const { document: d, approval } = is.record, of = (x: Genuine['files'][number]['result']) => is.files.filter((f) => f.result === x).map((f) => f.name), changed = of('changed'), extra = of('not_in_record'), missing = of('not_given'), bad = changed.length + extra.length > 0 || !is.logMatches;
  return <Note tone={bad ? 'stop' : is.current && !missing.length ? 'go' : 'wait'} role={bad ? 'alert' : 'status'}><div className="space-y-1.5">
    <p className="font-semibold">This workspace issued it on {when(is.record.issuedAt)}, and the record hasn’t changed.</p>
    <p>{d.name}, version {d.version}. Approved by {approval.stages.map((x) => `${x.name ?? 'someone unknown'} (${x.stage}${x.invitedBy ? `, guest of ${x.invitedBy}` : ''})`).join(', ')}.</p>
    <p>{is.current ? 'That approval still stands.' : is.current === false ? 'That approval no longer stands. The content or the rules have changed since.' : 'You can’t open this work, so Galley can’t say whether the approval still stands.'}</p>
    {changed.length > 0 && <p className="font-semibold">Changed since: {changed.join(', ')}. Go by the details here, not by {changed.length === 1 ? 'that file' : 'those files'}.</p>}
    {extra.length > 0 && <p className="font-semibold">Not part of this record: {extra.join(', ')}.</p>}
    {!is.logMatches && <p className="font-semibold">The audit log has changed since this was issued. Ask an admin to check it.</p>}
    {missing.length > 0 ? <p>{missing.length === is.files.length ? 'The files that came with it weren’t checked. Choose the whole ZIP to check them too.' : `Not checked: ${missing.join(', ')}.`}</p> : !changed.length && !extra.length && <p>The {is.files.length} files with it haven’t changed either.</p>}
  </div></Note>;
}
