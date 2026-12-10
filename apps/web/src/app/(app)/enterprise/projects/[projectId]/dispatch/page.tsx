import type { Metadata } from 'next';
import { EnterpriseDispatchDrafts } from '../../../../../../features/enterprise/EnterpriseDispatchDrafts';

export const metadata: Metadata = { title: 'Dispatch drafts — Enterprise Suite' };

export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <EnterpriseDispatchDrafts projectId={projectId} />;
}
