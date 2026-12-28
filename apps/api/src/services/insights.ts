import { and, desc, eq, gt, inArray, sql, type SQL } from 'drizzle-orm';
import { AI_LIMITS } from '@galley/ai';
import type { Actor } from '@galley/governance';
import { t, type Db } from '../db/index.js';

export type Source = 'person' | 'ai' | 'assistant';
export interface RuleExample { at: string; source: Source; email: { id: string; name: string }; library: string; where: string; message: string; attempted: string | null }
export interface RuleInsight { rule: string; refusals: number; by_source: Record<Source, number>; by_library: { id: string; name: string; refusals: number }[]; where: { name: string; refusals: number }[]; examples: RuleExample[]; hint: string | null }
export const MAX_ROWS = 5000;
type Tally = Omit<RuleInsight, 'by_library' | 'where' | 'hint'> & { libs: Map<string, { id: string; name: string; refusals: number }>; spots: Map<string, number> };
interface Entry { rule: string; path?: string; message: string; attempted?: unknown; label?: string }
const list = (x: unknown): Entry[] => (Array.isArray(x) ? (x as Entry[]) : []), none = (): Record<Source, number> => ({ person: 0, ai: 0, assistant: 0 });

/** Counts what the rules refused, from the audit log. Attempts repaired by AI count too, since the rule still got in the way. */
export async function ruleInsights(db: Db, actor: Actor, q: { days: number; libraryId?: string; limit: number }) {
  const since = new Date(Date.now() - q.days * 864e5).toISOString(), allowed = q.libraryId ? [q.libraryId] : actor.libraryIds;
  const w: SQL[] = [eq(t.auditLog.tenantId, actor.tenantId), eq(t.emails.tenantId, actor.tenantId), eq(t.auditLog.targetType, 'email'), inArray(t.auditLog.action, ['guardrail.declined', 'ai.generated', 'ai.proposed']), gt(t.auditLog.at, since), ...(allowed.length ? [inArray(t.emails.libraryId, allowed)] : [])];
  const rows = await db.select({ at: t.auditLog.at, via: t.auditLog.via, action: t.auditLog.action, data: t.auditLog.data, id: t.emails.id, name: t.emails.name, libraryId: t.libraries.id, library: t.libraries.name }).from(t.auditLog).innerJoin(t.emails, eq(t.emails.id, t.auditLog.targetId)).innerJoin(t.libraries, eq(t.libraries.id, t.emails.libraryId)).where(and(...w)).orderBy(desc(t.auditLog.seq)).limit(MAX_ROWS + 1);
  const truncated = rows.length > MAX_ROWS, used = rows.slice(0, MAX_ROWS), ids = [...new Set(used.map((r) => r.id))], names = new Map<string, Record<string, string>>();
  if (ids.length) for (const e of await db.select({ id: t.emails.id, modules: sql<Record<string, string> | null>`(select jsonb_object_agg(m->>'id', m->>'name') from jsonb_array_elements(${t.emails.doc}->'modules') m)` }).from(t.emails).where(inArray(t.emails.id, ids))) names.set(e.id, e.modules ?? {});
  const rules = new Map<string, Tally>(), totals = none();
  for (const r of used) {
    const ai = r.action !== 'guardrail.declined', source: Source = ai || r.data.ai ? 'ai' : r.via === 'web' ? 'person' : 'assistant';
    const found = ai ? (Array.isArray(r.data.rounds) ? (r.data.rounds as { declined?: unknown }[]).flatMap((x) => list(x.declined)) : []) : list(r.data.declined);
    for (const d of found) {
      // Voice is advice, and AI has extra limits of its own. Neither is a rule an admin can loosen.
      if (!d.rule || d.rule.startsWith('voice-') || AI_LIMITS.has(d.rule)) continue;
      const m = /^modules\.(\d+)/.exec(d.path ?? '')?.[1], where = d.label?.split(' / ')[0] || (m ? names.get(r.id)?.[m] ?? 'A module since removed' : /^(settings|tracking)/.test(d.path ?? '') ? (d.path!.startsWith('s') ? 'Settings' : 'Tracking') : 'Whole email');
      const x: Tally = rules.get(d.rule) ?? { rule: d.rule, refusals: 0, by_source: none(), libs: new Map(), spots: new Map(), examples: [] }; rules.set(d.rule, x);
      x.refusals++; x.by_source[source]++; totals[source]++; x.spots.set(where, (x.spots.get(where) ?? 0) + 1);
      const l = x.libs.get(r.libraryId) ?? { id: r.libraryId, name: r.library, refusals: 0 }; l.refusals++; x.libs.set(r.libraryId, l);
      if (x.examples.length < 5 && !x.examples.some((e) => e.message === d.message && e.source === source)) x.examples.push({ at: r.at, source, email: { id: r.id, name: r.name }, library: r.library, where, message: d.message.slice(0, 300), attempted: d.attempted === undefined || d.attempted === null ? null : (typeof d.attempted === 'string' ? d.attempted : JSON.stringify(d.attempted)).slice(0, 200) });
    }
  }
  const out = [...rules.values()].sort((a, b) => b.refusals - a.refusals).slice(0, q.limit).map(({ libs, spots, ...x }): RuleInsight => {
    const where = [...spots].map(([name, refusals]) => ({ name, refusals })).sort((a, b) => b.refusals - a.refusals).slice(0, 5), top = where[0]!, most = (n: number) => x.refusals >= 5 && n / x.refusals >= 0.6;
    const hint = most(top.refusals) ? `${top.refusals} of ${x.refusals} are in ${top.name}. Check whether that module's limits or starting copy fit how people use it.` : most(x.by_source.ai + x.by_source.assistant) ? 'Most come from AI or assistants. The rule may need a clearer reason or a suggested alternative.' : null;
    return { ...x, by_library: [...libs.values()].sort((a, b) => b.refusals - a.refusals), where, hint };
  });
  return { since, days: q.days, total: totals.person + totals.ai + totals.assistant, by_source: totals, rules: out, truncated };
}
