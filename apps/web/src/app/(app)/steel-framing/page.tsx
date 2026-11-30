import type { Metadata } from 'next';
import { SteelFramingView } from '../../../features/steelFraming/SteelFramingView';

export const metadata: Metadata = { title: 'Steel Framing' };

export default function Page() {
  return <SteelFramingView />;
}
