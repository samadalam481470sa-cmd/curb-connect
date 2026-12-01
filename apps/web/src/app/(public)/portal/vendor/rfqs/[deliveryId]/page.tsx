import { UuidSchema } from '@fieldline/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { VendorReviewedRfq } from '../../../../../../features/portal/VendorReviewedRfq';

export const metadata: Metadata = {
  title: 'Request for quote',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function Page({ params }: { params: Promise<{ deliveryId: string }> }) {
  const { deliveryId } = await params;
  if (!UuidSchema.safeParse(deliveryId).success) notFound();
  return <VendorReviewedRfq deliveryId={deliveryId.toLowerCase()} />;
}
