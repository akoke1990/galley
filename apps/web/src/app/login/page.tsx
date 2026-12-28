import type { Metadata } from 'next'; import { LoginForm } from './form';
export const metadata: Metadata = { title: 'Sign in' };
export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return <main className="grid min-h-screen place-items-center p-8"><div className="crop w-full max-w-sm bg-sheet p-8 shadow-sm"><p className="mb-6 text-xl font-bold tracking-tight">Galley</p><h1 className="mb-5">Sign in</h1><LoginForm next={next?.startsWith('/') && !/^\/[/\\]/.test(next) ? next : '/'} /></div></main>;
}
