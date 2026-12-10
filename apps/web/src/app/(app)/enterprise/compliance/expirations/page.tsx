import type { Metadata } from 'next';
import { VendorExpirationsWorkspace } from '../../../../../features/enterprise/VendorExpirationsWorkspace';

export const metadata: Metadata = { title: 'Credential expirations — Enterprise Suite' };

export default function Page() {
  return <VendorExpirationsWorkspace />;
}
