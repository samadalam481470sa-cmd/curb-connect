'use client';

import { ProjectDispatchSchedule } from '@fieldline/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { errorHint } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';

export function EnterpriseDispatchSchedule({ projectId }: { projectId: string }) {
  const { api } = useApi();
  const { orgId } = useSession();
  const project = '/enterprise/projects/' + projectId;
  const schedule = useQuery({
    queryKey: ['enterprise', orgId, 'confirmed-dispatch-schedule', projectId],
    queryFn: () =>
      api.get('/v1' + project + '/dispatch-schedule', { schema: ProjectDispatchSchedule }),
  });
  return (
    <section className="enterprise-stack" aria-label="Confirmed contractor work">
      <h3>Confirmed contractor work</h3>
      {schedule.isPending && <p role="status">Loading contractor schedules…</p>}
      {schedule.isError && (
        <p role="alert">
          {errorHint(schedule.error)}{' '}
          <button type="button" onClick={() => void schedule.refetch()}>
            Retry contractor schedules
          </button>
        </p>
      )}
      {schedule.data?.items.length === 0 && <p>No confirmed contractor schedules.</p>}
      {schedule.data && schedule.data.items.length > 0 && (
        <ul>
          {schedule.data.items.map((item) => (
            <li key={item.reservationId}>
              {item.crewName} · <time>{item.startsAt}</time> to <time>{item.endsAt}</time>
              {' · Work order ' + item.draftId + ' · Revision ' + item.draftRevision}
            </li>
          ))}
        </ul>
      )}
      <Link href={project + '/dispatch'}>Open work-order dispatch</Link>
    </section>
  );
}
