import type { Metadata } from 'next'; import { Device } from '../consent';
export const metadata: Metadata = { title: 'Connect a device' };
export default async function DevicePage({ searchParams }: { searchParams: Promise<{ code?: string }> }) { return <Device initial={(await searchParams).code ?? ''} />; }
