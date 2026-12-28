import type { Metadata } from 'next'; import { Consent } from './consent';
export const metadata: Metadata = { title: 'Connect an assistant' };
export default async function Connect({ searchParams }: { searchParams: Promise<Record<string, string>> }) { return <Consent query={await searchParams} />; }
