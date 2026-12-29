import type { Metadata } from 'next'; import { SetPassword } from './view';
export const metadata: Metadata = { title: 'Set a new password', robots: { index: false, follow: false }, referrer: 'no-referrer' };
export default function Page() { return <SetPassword />; }
