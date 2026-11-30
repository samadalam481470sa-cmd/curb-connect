import type { Metadata } from 'next';
import { SalesContractDraft } from '../../../../../../../features/enterprise/SalesContractDraft';

export const metadata: Metadata = { title: 'Sales contract draft — Enterprise Suite' };

export default async function Page({ params }: { params: Promise<{ opportunityId: string }> }) {
  const { opportunityId } = await params;
  return <SalesContractDraft opportunityId={opportunityId} />;
}
