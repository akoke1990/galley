'use client';
import type { Review } from '@/lib/types';
/** Every signature is in. One slim ribbon above the page, because the list beside it already says who signed and when. `fresh` plays the moment once, for the person who gave the last one. */
export function Signed({ review, fresh }: { review: Review; fresh: boolean }) {
  if (!review.stages.some((s) => s.decision === 'approved')) return null;
  return <section aria-label="Signatures" className={`mx-auto mb-4 flex max-w-[640px] items-center gap-4 rounded-sheet bg-deep py-2.5 pr-4 pl-5 text-white ${fresh ? 'motion-safe:animate-land' : ''}`}><div className="min-w-0 flex-1"><h2 className={`title text-lg leading-tight ${fresh ? 'w-fit motion-safe:animate-write' : ''}`}>Signed by everyone</h2><p className="mt-0.5 text-xs text-mint">Version {review.saveVersion}, content code <span className="font-mono">{review.contentHash.slice(0, 10)}</span>. This is the page that can ship.</p></div>
    <svg aria-hidden viewBox="0 0 120 120" className={`size-11 shrink-0 -rotate-12 ${fresh ? 'motion-safe:animate-stamp' : ''}`} style={{ animationDelay: '420ms' }}><path d="M60 3l8.6 7.2 10.6-3.7 5.6 9.7 11.2.3 1.6 11.1 10.2 4.7-2.6 10.9 7.7 8.2-6.5 9.1 4.2 10.4-9.4 6.2-.2 11.2-11 1.9-4.5 10.3-11-2.4L66 112.5l-9.3-6.3L46 110l-5.7-9.6-11.2-.2-1.7-11.1-10.2-4.6 2.5-10.9L12 65.5l6.4-9.2-4.3-10.3 9.4-6.2.1-11.2 11-2 4.4-10.3 11 2.3z" fill="#b5f3d0" /><path d="M41 59l13 13 25-28" fill="none" stroke="#043d29" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" /></svg></section>;
}
