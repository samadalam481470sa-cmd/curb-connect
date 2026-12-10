import { UuidSchema } from '@fieldline/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { VendorDispatchOffer } from '../../../../../../features/portal/VendorDispatchOffer';

export const metadata: Metadata = {
  title: 'Work-order offer',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function Page({ params }: { params: Promise<{ offerId: string }> }) {
  const { offerId } = await params;
  if (!UuidSchema.safeParse(offerId).success) notFound();
  return <VendorDispatchOffer offerId={offerId.toLowerCase()} />;
}
