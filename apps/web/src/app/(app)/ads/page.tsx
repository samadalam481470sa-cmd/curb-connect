import type { Metadata } from 'next';
import { AdsView } from '../../../features/ads/AdsView';

export const metadata: Metadata = { title: 'Ads' };

export default function Page() {
  return <AdsView />;
}
