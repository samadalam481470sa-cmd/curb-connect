import { BRAND } from '@fieldline/contracts';
import type { Metadata } from 'next';
import { readCutLength } from '../../../features/assistant/controls';
import { CurbWorkspace } from '../../../features/curb/CurbWorkspace';

export const metadata: Metadata = { title: BRAND.products.curb };

export default async function Page({ searchParams }: {
  searchParams: Promise<{ chatCutLength?: string | string[] }>;
}) {
  const proposal = readCutLength((await searchParams).chatCutLength);
  return <CurbWorkspace key={proposal ?? 'manual'} chatCutLength={proposal} />;
}
