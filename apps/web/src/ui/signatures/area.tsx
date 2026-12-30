'use client';
import Link from 'next/link'; import { usePathname } from 'next/navigation'; import type { ReactNode } from 'react';
import type { Me } from '@/lib/types'; import { useCan } from '../kit'; import { Page } from '../shell';
const TABS: { href: string; label: string; need?: Me['permissions'][number] }[] = [
  { href: '/signatures', label: 'Designs' },
  { href: '/signatures/people', label: 'People', need: 'signature.people' },
  { href: '/signatures/assignment', label: 'Assignment', need: 'signature.people' },
  { href: '/signatures/banners', label: 'Banners', need: 'signature.preview' },
  { href: '/signatures/rollout', label: 'Rollout', need: 'signature.rollout' },
];
/** The places signatures are run from, in the order a company sets them up. */
export function Area({ title, lead, action, children }: { title: string; lead?: ReactNode; action?: ReactNode; children: ReactNode }) {
  const path = usePathname(), can = useCan(), tabs = TABS.filter((t) => !t.need || can(t.need));
  return <Page title={title} lead={lead} action={action}>{tabs.length > 1 && <nav aria-label="Signatures" className="!mt-6 -mx-1 flex gap-1 overflow-x-auto border-b border-line px-1">{tabs.map((t) => <Link key={t.href} href={t.href} aria-current={path === t.href ? 'page' : undefined} className={`-mb-px border-b-2 px-3 py-2.5 whitespace-nowrap ${path === t.href ? 'border-act font-semibold text-act-dark' : 'border-transparent text-ink-2 hover:text-ink'}`}>{t.label}</Link>)}</nav>}{children}</Page>;
}
