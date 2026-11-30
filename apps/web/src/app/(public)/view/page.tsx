import type { Metadata } from 'next';
import { DocumentView } from '../../../features/portal/DocumentView';

export const metadata: Metadata = {
  title: 'Your document',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function Page() {
  return <DocumentView />;
}
