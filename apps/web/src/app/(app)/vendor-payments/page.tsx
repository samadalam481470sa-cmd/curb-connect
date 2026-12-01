import type { Metadata } from 'next';
import { VendorPaymentsView } from '../../../features/vendorPayments/VendorPaymentsView';

export const metadata: Metadata = { title: 'Vendor Payments' };

export default function Page() {
  return <VendorPaymentsView />;
}
