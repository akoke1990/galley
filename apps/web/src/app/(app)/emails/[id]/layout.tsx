import type { ReactNode } from 'react'; import { Workspace } from '@/ui/workspace';
export default function EmailLayout({ children }: { children: ReactNode }) { return <Workspace>{children}</Workspace>; }
