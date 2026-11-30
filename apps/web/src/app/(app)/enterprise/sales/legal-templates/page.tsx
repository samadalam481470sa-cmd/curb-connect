import type { Metadata } from 'next';
import { SalesLegalTemplatesView } from '../../../../../features/enterprise/SalesLegalTemplatesView';

export const metadata: Metadata = { title: 'Sales legal templates — Enterprise Suite' };

export default function Page() {
  return <SalesLegalTemplatesView />;
}
