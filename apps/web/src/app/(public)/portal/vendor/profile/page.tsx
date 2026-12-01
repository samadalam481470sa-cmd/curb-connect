import type { Metadata } from 'next';
import { EstablishedVendorProfiles } from '../../../../../features/portal/EstablishedVendorProfiles';

export const metadata: Metadata = {
  title: 'Vendor profile',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function Page() {
  return <EstablishedVendorProfiles />;
}
