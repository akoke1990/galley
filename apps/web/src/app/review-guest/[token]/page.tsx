import type { Metadata } from 'next';
import { GuestReview } from './view';

export const metadata: Metadata = {
  title: 'Guest review',
  robots: { index: false, follow: false },
};

export default async function GuestReviewPage({ params }: { params: Promise<{ token: string }> }) {
  return <GuestReview token={(await params).token} />;
}
