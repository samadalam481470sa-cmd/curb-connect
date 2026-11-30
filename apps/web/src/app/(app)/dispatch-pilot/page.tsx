import type { Metadata } from 'next';
import { DispatchPilotView } from '../../../features/concrete/DispatchPilotView';

export const metadata: Metadata = { title: 'Dispatch Pilot' };

export default function Page() {
  return <DispatchPilotView />;
}
