import type { Metadata } from 'next';
import { TruckTelematicsView } from '../../../features/concrete/TruckTelematicsView';

export const metadata: Metadata = { title: 'Truck Telematics' };

export default function Page() {
  return <TruckTelematicsView />;
}
