import type { Metadata } from 'next';
import { VendorDispatchInbox } from '../../../../../features/portal/VendorDispatchInbox';

export const metadata: Metadata = {
  title: 'Work-order inbox',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function Page() {
  return <VendorDispatchInbox />;
}
