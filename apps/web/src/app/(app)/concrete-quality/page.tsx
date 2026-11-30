import type { Metadata } from 'next';
import { ConcreteQualityView } from '../../../features/concrete/ConcreteQualityView';

export const metadata: Metadata = { title: 'Concrete Quality' };

export default function Page() {
  return <ConcreteQualityView />;
}
