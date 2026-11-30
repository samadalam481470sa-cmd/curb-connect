import { UuidSchema } from '@fieldline/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { HomeownerEstimateQuestionnaire } from '../../../../../../../features/portal/HomeownerEstimateQuestionnaire';

export const metadata: Metadata = {
  title: 'Project scope questionnaire',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!UuidSchema.safeParse(projectId).success) notFound();
  return <HomeownerEstimateQuestionnaire projectId={projectId.toLowerCase()} />;
}
