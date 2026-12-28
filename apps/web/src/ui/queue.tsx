'use client';
import Link from 'next/link'; import { useData } from '@/lib/api'; import { day } from '@/lib/doc'; import { Loading, Tag } from './kit';
interface Item { email: { id: string; name: string; lang: string }; stage: { name: string; dueAt: string; overdue: boolean }; yours: boolean; requestedAt: string }
export function ReviewQueue({ mine }: { mine?: boolean }) {
  const { data, error } = useData<Item[]>('/v1/reviews'); if (!data) return mine ? null : <Loading error={error} />;
  const list = mine ? data.filter((x) => x.yours) : data; if (!list.length) return mine ? null : <p className="rounded-md border border-dashed border-edge p-10 text-center text-soft">Nothing is in review.</p>;
  return <section className="rounded-md border border-line bg-sheet">{mine && <h2 className="border-b border-line px-4 py-2.5">Waiting on you</h2>}<ul>{list.map((x) => <li key={x.email.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0"><Link href={`/emails/${x.email.id}/review`} className="font-semibold underline decoration-line underline-offset-4 hover:decoration-act">{x.email.name}</Link><span className="text-soft">{x.stage.name}</span><span className="ml-auto flex items-center gap-2 text-sm text-soft">{!mine && x.yours && <Tag tone="act">Waiting on you</Tag>}{x.stage.overdue ? <Tag tone="stop">Overdue since {day(x.stage.dueAt)}</Tag> : `Due ${day(x.stage.dueAt)}`}</span></li>)}</ul></section>;
}
