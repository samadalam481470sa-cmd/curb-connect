import type { Metadata } from 'next';
import { DispatchFieldTodayView } from '../../../../../features/portal/DispatchFieldTodayView';

export const metadata: Metadata = {
  title: 'Today’s work orders',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function Page() {
  return <DispatchFieldTodayView />;
}
