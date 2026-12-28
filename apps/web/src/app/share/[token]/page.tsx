import type { Metadata } from 'next'; import { Shared } from './view';
export const metadata: Metadata = { title: 'Shared proof', robots: { index: false, follow: false } };
export default async function SharePage({ params }: { params: Promise<{ token: string }> }) { return <Shared token={(await params).token} />; }
