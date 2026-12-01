import type { Metadata } from 'next';
import { DrywallView } from '../../../features/drywall/DrywallView';

export const metadata: Metadata = { title: 'Drywall Materials' };

export default function Page() {
  return <DrywallView />;
}
