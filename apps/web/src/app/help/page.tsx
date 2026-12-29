import type { Metadata } from 'next'; import Link from 'next/link'; import { load, nav } from '@/lib/help'; import { Icon } from '@/ui/icons';
export const metadata: Metadata = { title: 'Help' }; export const dynamic = 'force-static';
export default function Help() {
  const page = load(''), steps = page.html.slice(page.html.indexOf('<h2 id="how-work-moves"')), roles = page.html.slice(page.html.indexOf('<h2 id="start-here-by-role"'), page.html.indexOf('<h2 id="how-work-moves"'));
  return <><h1>How can we help?</h1><p className="mt-2 max-w-[62ch] text-base text-soft">{page.lead}</p>
    <div className="mt-9 space-y-9">{nav().map((g) => <section key={g.title} aria-label={g.title}><h2 className="mb-3">{g.title}</h2><ul className="grid gap-3 sm:grid-cols-2">{g.pages.map((p) => <li key={p.slug}><Link href={`/help/${p.slug}`} className="sheet group flex h-full items-start gap-3 p-5 transition-shadow duration-150 hover:shadow-lift"><span className="min-w-0 flex-1"><span className="title block text-lg">{p.title}</span><span className="mt-1 block text-sm text-soft">{p.lead}</span></span><Icon n="chevron" size={14} className="mt-2 shrink-0 -rotate-90 text-soft group-hover:text-act" /></Link></li>)}</ul></section>)}</div>
    <div className="guide mt-12" dangerouslySetInnerHTML={{ __html: roles + steps }} /></>;
}
