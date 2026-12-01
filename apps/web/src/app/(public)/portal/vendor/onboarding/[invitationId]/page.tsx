import { UuidSchema } from '@fieldline/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { VendorOnboardingInvitationView } from '../../../../../../features/portal/VendorOnboardingInvitationView';

export const metadata: Metadata = {
  title: 'Vendor onboarding invitation',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function Page({ params }: { params: Promise<{ invitationId: string }> }) {
  const { invitationId } = await params;
  if (!UuidSchema.safeParse(invitationId).success) notFound();
  return <VendorOnboardingInvitationView invitationId={invitationId.toLowerCase()} />;
}
