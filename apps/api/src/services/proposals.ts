import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { canonicalJson, findElement, findModule, mergePatch, sha256, type Doc, type ElementPatch } from '@galley/ast';
import { GalleyError, type Actor } from '@galley/governance';
import { t, type Tx } from '../db/index.js';
import type { ClientOp } from './documents.js';

export type ProposalKind = 'edits' | 'fixes' | 'audiences' | 'localize';
/** How AI was involved in a write. `matched`: the same copy or change was suggested earlier, but the request did not say so. */
export type AiLabel = { how: 'generated'; provider: string; model: string } | { how: 'accepted'; proposal: string; kind: string; provider: string; model: string; accepted: number; offered: number } | { how: 'matched'; proposal: string; kind: string; provider: string; model: string; matched: number; sent: number };
export const PROPOSAL_MS = 60 * 60_000, MATCH_MS = 24 * 60 * 60_000;
const Payload = z.object({ id: z.string(), tenant: z.string(), user: z.string(), email: z.string(), saveVersion: z.number(), expires: z.number(), kind: z.string(), provider: z.string(), model: z.string(), ops: z.array(z.object({ hash: z.string(), requires: z.array(z.number()) })) });
export type SealedProposal = z.infer<typeof Payload>;

export const opHash = (op: ClientOp) => sha256(canonicalJson(op)).slice(0, 32);
const mac = (secret: string, body: string) => createHmac('sha256', createHmac('sha256', secret).update('galley-ai-proposal').digest()).update(body).digest();

/** Binds a set of suggestions to one person, email and version. Needs no storage: the signature is the record. */
export function sealProposal(secret: string, p: Omit<SealedProposal, 'id' | 'expires'>, now = Date.now()): { token: string; sealed: SealedProposal } {
  const sealed = { ...p, id: randomBytes(9).toString('base64url'), expires: now + PROPOSAL_MS }, body = Buffer.from(JSON.stringify(sealed)).toString('base64url');
  return { token: `aip_${body}.${mac(secret, body).toString('base64url')}`, sealed };
}
export function openProposal(secret: string, actor: Actor, emailId: string, token: string, now = Date.now()): SealedProposal {
  if (actor.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'A person accepts AI suggestions in Galley. Connections can\'t.');
  const bad = () => new GalleyError('VALIDATION', 'These suggestions could not be verified. Ask for new ones.'), [, body, sig] = /^aip_([\w-]+)\.([\w-]+)$/.exec(token) ?? [];
  if (!body || !sig) throw bad();
  const want = mac(secret, body), got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw bad();
  const p = Payload.parse(JSON.parse(Buffer.from(body, 'base64url').toString()));
  if (p.tenant !== actor.tenantId || p.user !== actor.userId || p.email !== emailId) throw new GalleyError('PERMISSION_DENIED', 'Suggestions can be accepted only by the person who asked for them, on the same email.');
  if (p.expires < now) throw new GalleyError('INVALID_STATE', 'These suggestions have expired. Ask for new ones.', { expired: new Date(p.expires).toISOString() });
  return p;
}
/** The accepted part, in the order it was suggested. Anything changed, added or missing a part it needs is refused whole. */
export function chosenOps(p: SealedProposal, ops: ClientOp[]): ClientOp[] {
  const picked = ops.map((op) => ({ op, n: p.ops.findIndex((x) => x.hash === opHash(op)) })), ids = new Set(picked.map((x) => x.n)), name = (n: number) => `c${n + 1}`;
  if (ids.has(-1)) throw new GalleyError('VALIDATION', 'One of these changes is not what AI suggested. Accept the suggestions as they are, then make your own edits separately.', { positions: picked.flatMap((x, i) => (x.n < 0 ? [i] : [])) });
  if (ids.size !== picked.length) throw new GalleyError('VALIDATION', 'The same suggestion was sent twice.');
  const missing = picked.flatMap((x) => p.ops[x.n]!.requires.filter((r) => !ids.has(r)).map((r) => ({ change: name(x.n), requires: name(r) })));
  if (missing.length) throw new GalleyError('VALIDATION', `Some suggestions depend on others: ${missing.map((m) => `${m.change} needs ${m.requires}`).join(', ')}.`, { missing });
  return picked.sort((a, b) => a.n - b.n).map((x) => x.op);
}
/** The words in rich text, without formatting. */
const said = (v: unknown): string => (Array.isArray(v) ? v.map((x) => (Array.isArray(x) || (x && typeof x === 'object' && ('runs' in x || 'items' in x)) ? ` ${said(x)} ` : said(x))).join('') : v && typeof v === 'object' ? ('text' in v ? String(v.text) : said((v as { runs?: unknown }).runs ?? (v as { items?: unknown }).items ?? [])) : '');
const DYNAMIC_ID = /^dyn_(\d+)_/;
/** What an operation says, one hash for each piece of copy or setting. Spacing, formatting and how pieces are grouped into operations don't matter. With `doc`, pieces that change nothing are left out. */
export function piecesOf(op: ClientOp, doc?: Doc): string[] {
  const out = new Set<string>(), add = (...x: unknown[]) => out.add(sha256(canonicalJson(x)).slice(0, 24)), words = (v: unknown) => (typeof v === 'string' ? v : (Array.isArray(v) && said(v)) || canonicalJson(v ?? null)).replace(/\s+/g, ' ').trim();
  // Audience is left out on purpose: suggested words are still suggested words when they are saved for someone else.
  const element = (moduleId: number, id: number, patch: ElementPatch, segment?: string) => {
    const m = doc && findModule(doc, moduleId), base = m && findElement(m, id), seg = segment && m?.dynamic?.set.segments.find((s) => s.id === segment || s.name === segment)?.id, over = m?.dynamic?.versions.find((v) => v.segmentId === seg)?.overrides[id], el = base && over ? mergePatch(base, over) : base;
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      const now = el ? (el as unknown as Record<string, unknown>)[k] : undefined;
      if ((k === 'style' || k === 'variables') && v && typeof v === 'object') { for (const [n, x] of Object.entries(v)) { const old = Array.isArray(now) ? (now as { key: string; value: unknown }[]).find((y) => y.key === n)?.value : (now as Record<string, unknown> | undefined)?.[n]; if (x !== undefined && !(el && words(old) === words(x))) add('element', moduleId, id, k, n, words(x)); } }
      else if (!(el && canonicalJson(now ?? null) === canonicalJson(v))) add('element', moduleId, id, k, words(v));
    }
  };
  switch (op.op) {
    case 'update_settings':
    case 'set_settings': for (const k of ['title', 'subject', 'preheader', 'plainTextOverride'] as const) if (op[k] !== undefined && words(op[k]) !== words(doc?.settings[k] ?? null)) add('setting', k, words(op[k])); break;
    case 'set_tracking': for (const [k, v] of Object.entries(op.values)) if (doc?.tracking[k] !== v) add('tracking', k, v); break;
    case 'update_element': element(op.moduleId, op.elementId, op.patch); break;
    case 'update_segment': for (const e of op.segment.elements ?? []) element(Number(DYNAMIC_ID.exec(op.dynamicId)?.[1]), e.id, e.patch, op.segment.segment); if (!op.segment.elements?.length) add(op); break;
    case 'apply_segment_set': add('set', op.moduleId, op.segmentSetId); for (const s of op.segments ?? []) for (const e of s.elements ?? []) element(op.moduleId, e.id, e.patch, s.segment); break;
    case 'add_module': add('add', op.key); break;
    default: add(op);
  }
  return [...out];
}
/** Recognizes suggested changes that arrive without their proposal, so the label can't be dropped by leaving it out. */
export async function matchProposals(tx: Tx, tenantId: string, emailId: string, ops: ClientOp[], doc: Doc): Promise<AiLabel | null> {
  const sent = [...new Set(ops.flatMap((op) => piecesOf(op, doc)))]; if (!sent.length) return null;
  const rows = await tx.select({ data: t.auditLog.data }).from(t.auditLog).where(and(eq(t.auditLog.tenantId, tenantId), eq(t.auditLog.targetId, emailId), eq(t.auditLog.action, 'ai.proposed'), gt(t.auditLog.at, new Date(Date.now() - MATCH_MS).toISOString()), sql`${t.auditLog.data}->'pieces' ?| array[${sql.join(sent.map((x) => sql`${x}`), sql`, `)}]::text[]`)).orderBy(desc(t.auditLog.seq)).limit(200);
  let best: Extract<AiLabel, { how: 'matched' }> | null = null; const seen = new Set<string>();
  for (const { data: d } of rows) { const known = new Set(Array.isArray(d.pieces) ? d.pieces : []), hits = sent.filter((x) => known.has(x)); for (const x of hits) seen.add(x); if (hits.length > (best?.matched ?? 0)) best = { how: 'matched', proposal: String(d.proposal), kind: String(d.kind), provider: String(d.provider), model: String(d.model), matched: hits.length, sent: sent.length }; }
  // Pieces can come from several proposals. The one with the most is named, and all of them are counted.
  return best && { ...best, matched: seen.size };
}
