import { UuidSchema } from '@fieldline/contracts';
import { notFound } from 'next/navigation';
import { EnterpriseDispatchCompletionReviews } from '../../../../../../../features/enterprise/EnterpriseDispatchCompletionReviews';

export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!UuidSchema.safeParse(projectId).success) notFound();
  return <EnterpriseDispatchCompletionReviews projectId={projectId.toLowerCase()} />;
}
