import '@fontsource-variable/schibsted-grotesk'; import '@fontsource-variable/spline-sans-mono'; import './globals.css';
import type { Metadata } from 'next'; import type { ReactNode } from 'react';
export const metadata: Metadata = { title: { default: 'Galley', template: '%s · Galley' }, description: 'Governed creation for email and landing pages' };
export default function Root({ children }: { children: ReactNode }) { return <html lang="en"><body>{children}</body></html>; }
