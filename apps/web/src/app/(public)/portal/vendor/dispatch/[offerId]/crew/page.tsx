import { UuidSchema } from '@fieldline/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { DispatchCrewControls } from '../../../../../../../features/portal/DispatchCrewControls';

export const metadata: Metadata = {
  title: 'Work-order crew schedule',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function Page({ params }: { params: Promise<{ offerId: string }> }) {
  const { offerId } = await params;
  if (!UuidSchema.safeParse(offerId).success) notFound();
  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <section className="js-public__card">
        <DispatchCrewControls offerId={offerId.toLowerCase()} />
      </section>
    </main>
  );
}
