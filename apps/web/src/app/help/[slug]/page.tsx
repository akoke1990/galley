import type { Metadata } from 'next'; import Link from 'next/link'; import { load, SLUGS } from '@/lib/help';
export const dynamic = 'force-static', dynamicParams = false; export const generateStaticParams = () => SLUGS.map((slug) => ({ slug }));
type Props = { params: Promise<{ slug: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> { const { title, lead } = load((await params).slug); return { title: `${title} · Help`, description: lead }; }
export default async function HelpPage({ params }: Props) {
  const { slug } = await params, p = load(slug), i = SLUGS.indexOf(slug), next = SLUGS[i + 1];
  return <article className="max-w-[46rem]"><h1>{p.title}</h1><p className="mt-2 text-base text-soft">{p.lead}</p>
    {p.heads.length > 2 && <nav aria-label="On this page" className="mt-6 rounded-sheet bg-desk p-5"><p className="mb-2 text-xs text-soft">On this page</p><ul className="gap-x-8 text-sm sm:columns-2">{p.heads.map((h) => <li key={h.id} className="break-inside-avoid py-1"><a href={`#${h.id}`} className="font-medium text-act-dark underline-offset-4 hover:underline">{h.text}</a></li>)}</ul></nav>}
    <div className="guide mt-8" dangerouslySetInnerHTML={{ __html: p.html }} />
    {next && <p className="mt-12 border-t border-line pt-5 text-sm text-soft">Next page: <Link href={`/help/${next}`} className="font-semibold text-act-dark underline underline-offset-4">{load(next).title}</Link></p>}</article>;
}
