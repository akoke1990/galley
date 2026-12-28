'use client';
import { ReviewQueue } from '@/ui/queue'; import { Page } from '@/ui/shell';
export default function Reviews() { return <Page title="Reviews" lead="Every campaign in review and the stage it is waiting on."><ReviewQueue /></Page>; }
