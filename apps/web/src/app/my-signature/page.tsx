import type { Metadata } from 'next'; import { Mine } from './view';
export const metadata: Metadata = { title: { absolute: 'Your email signature' }, robots: { index: false, follow: false }, referrer: 'no-referrer' };
export default function MySignature() { return <Mine />; }
