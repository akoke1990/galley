import type { ReactNode } from 'react'; import { Workspace } from '@/ui/workspace';
export default function SignatureLayout({ children }: { children: ReactNode }) { return <Workspace>{children}</Workspace>; }
