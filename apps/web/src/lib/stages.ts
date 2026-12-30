import type { EmailBrief, EmailFull, Stage as Signer } from './types'; import { words } from './doc';
export type StageState = 'done' | 'now' | 'wait' | 'stop' | 'todo';
export interface Stage { key: string; label: string; at: string; state: StageState; note: string }
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const role = (s?: Pick<Signer, 'role'>) => (s ? words(s.role) : 'a reviewer');
/** Where a campaign stands at each gate. Every state and note comes from its checks, its review or its status. Nothing is guessed: the server
 *  accepts a review request only when every check passes, so a campaign past that gate without a current report says so. */
export function stagesOf(e: EmailFull): Stage[] {
  const r = e.review && e.review.status !== 'superseded' ? e.review : null, fresh = e.qa && !e.qa.stale ? e.qa : null, block = fresh?.issues.filter((i) => i.severity === 'block').length ?? 0, past = e.status !== 'draft', next = r?.stages.find((s) => !s.decision), asked = e.status === 'draft' && r?.status === 'changes_requested' ? r.stages.find((s) => s.decision === 'changes_requested') : undefined, signed = r?.stages.filter((s) => s.decision === 'approved').length ?? 0, voided = e.review?.status === 'superseded', again = !!r?.redrawn && e.status !== 'deployed';
  return [
    { key: 'build', label: 'Build', at: '', state: asked ? 'now' : past || fresh ? 'done' : 'now', note: asked ? 'Make the changes' : past || fresh ? `Version ${e.save_version}` : 'In progress' },
    ...(e.channel === 'email' ? [{ key: 'audiences', label: 'Audiences', at: '/audiences', state: e.variants.length > 1 || past ? 'done' as const : fresh ? 'done' as const : 'todo' as const, note: e.variants.length > 1 ? plural(e.variants.length, 'version') : 'One for everyone' }] : []),
    ...(e.channel === 'signature' ? [{ key: 'faces', label: 'Real people', at: '/faces', state: 'done' as const, note: 'See everyone' }] : []),
    { key: 'checks', label: 'Checks', at: '/checks', state: block ? 'stop' : fresh?.passed || past ? 'done' : 'todo', note: block ? `${block} to fix` : fresh?.passed ? 'Passed' : past ? 'Passed for review' : e.qa ? 'Run again' : 'Not run yet' },
    { key: 'review', label: 'Review', at: '/review', state: asked || again ? 'stop' : e.status === 'in_review' ? 'wait' : e.status === 'draft' ? (fresh?.passed ? 'now' : 'todo') : 'done', note: asked ? 'Changes asked' : again ? 'Needs a new review' : e.status === 'in_review' ? `With ${role(next).toLowerCase()}` : e.status === 'draft' ? (voided ? 'Ended by an edit' : fresh?.passed ? 'Ready to send' : 'Not sent') : plural(signed, 'signature') },
    { key: 'release', label: e.channel === 'signature' ? 'Roll out' : 'Release', at: '/release', state: e.status === 'deployed' ? 'done' : e.status === 'approved' && !again ? 'now' : 'todo', note: e.status === 'deployed' ? 'On the platform' : e.status === 'approved' && !again ? 'Ready' : 'Locked until signed' },
  ];
}
/** The same line from the list alone. A draft's checks are not in the list, so nothing is said about them. */
export function stagesOfBrief(e: EmailBrief, waiting?: string): Stage[] {
  const at = { draft: 0, in_review: 3, approved: 4, deployed: 5 }[e.status], all: [string, string, string][] = [['build', 'Build', ''], ['audiences', 'Audiences', '/audiences'], ['checks', 'Checks', '/checks'], ['review', 'Review', '/review'], ['release', 'Release', '/release']];
  return all.map(([key, label, href], i) => ({ key, label, at: href, state: i < at ? 'done' as const : i > at ? 'todo' as const : e.status === 'in_review' ? 'wait' as const : 'now' as const, note: i !== at ? '' : e.status === 'in_review' ? (waiting ? `With ${waiting}` : 'In progress') : e.status === 'approved' ? 'Ready' : 'In progress' })).filter((s) => e.channel === 'email' || s.key !== 'audiences');
}
export const SAYS: Record<StageState, string> = { done: 'done', now: 'ready to work on', wait: 'waiting', stop: 'needs a fix', todo: 'not yet' };
