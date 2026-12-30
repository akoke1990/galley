import { homeOf } from './doc'; import type { EmailFull, Me } from './types';
export interface Step { label: string; href: string; detail?: string; tone: 'stop' | 'wait' | 'go' | 'plain' }
/** The one thing that moves this campaign forward, read from its checks, its review and what this person may do. */
export function nextStep(e: EmailFull, can: (p: Me['permissions'][number]) => boolean): Step | null {
  const at = homeOf(e), sig = e.channel === 'signature', r = e.review, edits = can('email.edit');
  if (e.status === 'deployed') return null;
  if (r?.redrawn) return can('review.request') ? { label: 'Request review again', href: `${at}/review`, detail: 'It comes out differently now, so earlier sign-offs no longer count.', tone: 'stop' } : null;
  if (e.status === 'approved') return can(sig ? 'signature.rollout' : 'email.deploy') ? { label: sig ? 'Roll it out' : 'Release it', href: `${at}/release`, detail: 'Every stage has signed off.', tone: 'go' } : null;
  if (e.status === 'in_review') { const now = r?.stages.find((s) => !s.decision); return { label: 'See the review', href: `${at}/review`, detail: now && `Waiting for ${now.name}.`, tone: 'wait' }; }
  if (!edits) return null;
  const asked = r?.status === 'changes_requested' ? r.stages.find((s) => s.decision === 'changes_requested') : undefined;
  if (asked && r!.contentHash === e.content_hash) return { label: 'Make the changes', href: at, detail: `${asked.name} asked for changes${asked.note ? `: “${asked.note}”` : '.'}`, tone: 'stop' };
  if (!e.qa || e.qa.stale) return { label: 'Run checks', href: `${at}/checks`, detail: e.qa ? 'It changed since the last check.' : 'It has not been checked yet.', tone: 'plain' };
  const n = e.qa.issues.filter((i) => i.severity === 'block').length;
  if (n) return { label: `Fix ${n} ${n === 1 ? 'issue' : 'issues'}`, href: `${at}/checks`, detail: 'These block the review.', tone: 'stop' };
  return can('review.request') ? { label: 'Send for review', href: `${at}/review`, detail: 'Checks pass for every version.', tone: 'go' } : null;
}
