import type { Metadata } from 'next';
import { EnterpriseVendorWorkspace } from '../../../../features/enterprise/EnterpriseVendorWorkspace';

export const metadata: Metadata = { title: 'Vendors — Enterprise Suite' };

export default function Page() {
  return <EnterpriseVendorWorkspace area="directory" />;
}
