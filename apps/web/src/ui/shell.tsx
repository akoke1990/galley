'use client';
import Link from 'next/link'; import { usePathname } from 'next/navigation'; import type { ReactNode } from 'react';
import { post, useData } from '@/lib/api'; import { words } from '@/lib/doc'; import type { Me } from '@/lib/types'; import { Loading, MeContext, ToastHost } from './kit';
type Item = { href: string; label: string; need?: Me['permissions'][number] };
const WORK: Item[] = [{ href: '/', label: 'Campaigns' }, { href: '/reviews', label: 'Reviews' }, { href: '/renders', label: 'Render lab' }, { href: '/images', label: 'Images' }];
const RULES: Item[] = [{ href: '/admin/brand', label: 'Brand Books', need: 'brand.manage' }, { href: '/admin/modules', label: 'Modules', need: 'module.manage' }, { href: '/admin/segments', label: 'Segments', need: 'segment.manage' }, { href: '/admin/libraries', label: 'Libraries', need: 'brand.manage' }, { href: '/admin/people', label: 'People', need: 'user.manage' }, { href: '/admin/settings', label: 'Connections', need: 'settings.manage' }, { href: '/audit', label: 'Audit log', need: 'audit.read' }];
export function Shell({ children }: { children: ReactNode }) {
  const { data: me, error } = useData<Me>('/v1/me'), path = usePathname();
  if (!me) return <main className="p-10"><Loading error={error} /></main>;
  const on = (h: string) => (h === '/' ? path === '/' || path.startsWith('/emails') || path === '/new' : path.startsWith(h)), rules = RULES.filter((r) => !r.need || me.permissions.includes(r.need));
  const link = (i: Item) => <li key={i.href}><Link href={i.href} aria-current={on(i.href) ? 'page' : undefined} className={`block rounded-[5px] px-2.5 py-1.5 ${on(i.href) ? 'bg-ink font-semibold text-white' : 'hover:bg-line/60'}`}>{i.label}</Link></li>;
  return <MeContext.Provider value={me}><ToastHost><a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-sheet focus:p-3">Skip to content</a>
    <div className="flex min-h-screen max-md:flex-col"><nav aria-label="Main" className="flex w-44 shrink-0 flex-col gap-5 border-r border-line p-3 max-md:w-full max-md:flex-row max-md:flex-wrap max-md:border-b md:sticky md:top-0 md:h-screen md:overflow-y-auto">
      <div className="px-2.5 pt-1"><p className="text-lg font-bold tracking-tight">Galley</p><p className="text-xs text-soft">{me.tenant.name}</p></div>
      <ul className="space-y-0.5 max-md:flex max-md:flex-wrap">{WORK.map(link)}</ul>{rules.length > 0 && <div><p className="mb-1 px-2.5 text-xs font-semibold text-soft">Governance</p><ul className="space-y-0.5 max-md:flex max-md:flex-wrap">{rules.map(link)}</ul></div>}
      <div className="mt-auto space-y-1 px-2.5 text-sm"><p className="font-semibold">{me.name}</p><p className="text-xs text-soft">{words(me.role)}</p><Link href="/connections" className="block text-act underline">Connected assistants</Link><button type="button" className="text-act underline" onClick={async () => { await post('/v1/auth/logout').catch(() => undefined); location.assign('/login'); }}>Sign out</button></div>
    </nav><main id="main" className="min-w-0 flex-1">{children}</main></div></ToastHost></MeContext.Provider>;
}
export function Page({ title, action, children, lead }: { title: string; action?: ReactNode; children: ReactNode; lead?: ReactNode }) { return <div className="mx-auto max-w-6xl space-y-5 px-6 py-7"><title>{`${title} · Galley`}</title><header className="flex flex-wrap items-end justify-between gap-3"><div><h1>{title}</h1>{lead && <p className="mt-1 max-w-[65ch] text-soft">{lead}</p>}</div>{action}</header>{children}</div>; }
