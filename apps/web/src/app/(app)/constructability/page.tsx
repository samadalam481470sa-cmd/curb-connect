import type { Metadata } from 'next';
import { ConstructabilityView } from '../../../features/constructability/ConstructabilityView';

export const metadata: Metadata = { title: 'Schedule Quality' };

export default function Page() {
  return <ConstructabilityView />;
}
