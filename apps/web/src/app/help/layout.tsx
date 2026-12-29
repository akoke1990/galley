import Link from 'next/link'; import type { ReactNode } from 'react';
import { index, nav } from '@/lib/help'; import { Mark } from '@/ui/icons'; import { HelpNav, HelpSearch } from './nav';
/** Open to everyone: people locked out, and employees with only a signature link, need it most. */
export default function HelpLayout({ children }: { children: ReactNode }) {
  const groups = nav().map((g) => ({ title: g.title, pages: g.pages.map(({ slug, title }) => ({ slug, title })) }));
  return <><a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-sheet focus:p-3">Skip to content</a>
    <header className="sticky top-0 z-40 bg-sheet shadow-[0_1px_0_var(--color-line)]"><div className="mx-auto flex max-w-6xl items-center gap-5 px-8 py-3 max-md:flex-wrap max-md:gap-x-3 max-md:gap-y-2.5 max-md:px-4"><Link href="/help" className="flex items-center gap-3 rounded-ctl"><Mark /><span className="font-title text-xl leading-none font-medium tracking-tight">Galley Help</span></Link><div className="min-w-0 flex-1 max-md:order-3 max-md:basis-full"><HelpSearch entries={index()} /></div><Link href="/" className="rounded-ctl px-3 py-2 text-sm font-semibold whitespace-nowrap shadow-ctl hover:bg-desk max-md:ml-auto">Open Galley</Link></div></header>
    <div className="mx-auto flex max-w-6xl gap-12 px-8 max-lg:block max-md:px-4"><HelpNav groups={groups} /><main id="main" className="min-w-0 flex-1 py-10 max-md:py-6">{children}</main></div></>;
}
