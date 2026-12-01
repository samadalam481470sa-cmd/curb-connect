import type { Metadata } from 'next';
import { LiveOperationsView } from '../../../features/concrete/LiveOperationsView';

export const metadata: Metadata = { title: 'Live Operations' };

export default function Page() {
  return <LiveOperationsView />;
}
