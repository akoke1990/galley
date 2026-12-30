'use client';
import { SignaturePreviewProvider } from '@/lib/signers';
import { Builder } from '@/ui/builder/builder';

export default function DesignPage() { return <SignaturePreviewProvider><Builder /></SignaturePreviewProvider>; }
