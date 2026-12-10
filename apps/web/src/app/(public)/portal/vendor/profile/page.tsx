import type { Metadata } from 'next';
import { Suspense } from 'react';
import { EstablishedVendorProfiles } from '../../../../../features/portal/EstablishedVendorProfiles';

export const metadata: Metadata = {
  title: 'Vendor profile',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function Page() {
  return (
    <Suspense
      fallback={
        <main className="js-public" aria-busy="true">
          <p role="status">Loading vendor profiles…</p>
        </main>
      }
    >
      <EstablishedVendorProfiles />
    </Suspense>
  );
}
