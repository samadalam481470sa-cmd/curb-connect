import { UuidSchema } from '@fieldline/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { EnterpriseVendorWorkspace } from '../../../../../features/enterprise/EnterpriseVendorWorkspace';

export const metadata: Metadata = { title: 'Vendor record — Enterprise Suite' };

export default async function Page({ params }: { params: Promise<{ vendorId: string }> }) {
  const { vendorId } = await params;
  if (!UuidSchema.safeParse(vendorId).success) notFound();
  return <EnterpriseVendorWorkspace area="detail" vendorId={vendorId.toLowerCase()} />;
}
