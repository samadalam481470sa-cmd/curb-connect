import type { Metadata } from 'next';
import { EstimateAssemblyLibrary } from '../../../../../features/enterprise/EstimateAssemblyLibrary';

export const metadata: Metadata = { title: 'Estimate assemblies — Enterprise Suite' };

export default function Page() {
  return <EstimateAssemblyLibrary />;
}
