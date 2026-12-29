import type { Metadata } from 'next'; import { Mark } from '@/ui/icons'; import { LoginForm } from './form'; import { Showpiece } from './showpiece';
export const metadata: Metadata = { title: 'Sign in' };
export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; sso_error?: string }> }) {
  const { next, sso_error: problem } = await searchParams;
  return <main className="grid min-h-screen max-xl:grid-rows-[auto_1fr] xl:grid-cols-[minmax(24rem,30rem)_minmax(0,1fr)]"><div className="flex flex-col justify-center bg-sheet px-14 py-12 max-xl:justify-start max-sm:px-6 max-sm:py-9"><div className="mx-auto w-full max-w-sm"><p className="mb-14 flex items-center gap-3 font-title text-2xl font-medium tracking-tight max-xl:mb-8"><Mark size={34} />Galley</p><h1 className="mb-7">Sign in</h1><LoginForm next={next?.startsWith('/') && !/^\/[/\\]/.test(next) ? next : '/'} {...(problem ? { problem } : {})} /><p className="mt-8 text-sm"><a href="/help/fix-a-problem#i-cant-sign-in" className="font-medium text-act-dark underline underline-offset-4">Help with signing in</a></p></div></div><Showpiece /></main>;
}
