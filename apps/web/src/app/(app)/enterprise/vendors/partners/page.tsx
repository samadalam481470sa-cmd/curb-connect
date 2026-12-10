import type { Metadata } from 'next';
import { SharedPartnerVendors } from '../../../../../features/enterprise/SharedPartnerVendors';

export const metadata: Metadata = { title: 'Shared vendor profiles — Enterprise Suite' };

export default function Page() {
  return <SharedPartnerVendors />;
}
