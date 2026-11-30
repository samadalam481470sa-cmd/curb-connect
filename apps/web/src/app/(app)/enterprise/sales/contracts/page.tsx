import type { Metadata } from 'next';
import { SalesContractDrafts } from '../../../../../features/enterprise/SalesContractDrafts';

export const metadata: Metadata = { title: 'Sales contracts — Enterprise Suite' };

export default function Page() {
  return <SalesContractDrafts />;
}
