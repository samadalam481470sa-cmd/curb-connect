import type { Metadata } from 'next';
import { ProductLedgerView } from '../../../features/productLedger/ProductLedgerView';

export const metadata: Metadata = { title: 'Product Ledger' };

export default function Page() {
  return <ProductLedgerView />;
}
