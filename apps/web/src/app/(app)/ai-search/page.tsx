import type { Metadata } from 'next';
import { AiSearchView } from '../../../features/assistant/AiSearchView';

export const metadata: Metadata = { title: 'AI Search' };

export default function Page() {
  return <AiSearchView />;
}
