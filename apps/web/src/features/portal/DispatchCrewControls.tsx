'use client';

import { DispatchCrewReservation, DispatchCrewSchedule } from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { createApiClient, errorHint } from '../../lib/api';

const api = createApiClient();

export function DispatchCrewControls({ offerId }: { offerId: string }) {
  const path = '/v1/portal/vendor/dispatch/' + offerId + '/crew-schedule';
  const query = useQuery({
    queryKey: ['portal', 'dispatch-crew', offerId],
    queryFn: () => api.get(path, { schema: DispatchCrewSchedule }),
    gcTime: 0,
    retry: false,
  });
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; requestId: string } | null>(null);
  const save = useMutation({
    mutationFn: (input: { crewId: string; notes: string | null; clientRequestId: string }) =>
      api.post(path, input, { schema: DispatchCrewReservation }),
    onSuccess: () => query.refetch(),
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!query.data || save.isPending) return;
    const fields = new FormData(event.currentTarget);
    const crewId = String(fields.get('crew'));
    const notes = String(fields.get('notes')).trim() || null;
    const key = JSON.stringify([crewId, notes]);
    if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
    setError('');
    try {
      await save.mutateAsync({ crewId, notes, clientRequestId: attempt.current.requestId });
    } catch (cause) {
      setError(errorHint(cause));
      await query.refetch();
    }
  }

  return (
    <section aria-label="Crew schedule">
      <h2>Crew schedule</h2>
      {query.isPending && <p role="status">Checking crew availability…</p>}
      {query.isError && (
        <p role="alert">
          {errorHint(query.error)}{' '}
          <button type="button" onClick={() => void query.refetch()}>
            Retry crew schedule
          </button>
        </p>
      )}
      {query.data?.reservation && (
        <p role="status">
          {query.data.reservation.crewName} confirmed for{' '}
          <time>{query.data.reservation.startsAt}</time> to{' '}
          <time>{query.data.reservation.endsAt}</time>
        </p>
      )}
      {query.data && !query.data.reservation && (
        <form aria-label="Confirm crew schedule" onSubmit={submit}>
          <fieldset disabled={save.isPending}>
            <legend>Assign an available crew</legend>
            <label>
              Crew{' '}
              <select name="crew" required>
                <option value="">Choose a crew</option>
                {query.data.crews.map(({ id, name, conflicts }) => (
                  <option key={id} value={id} disabled={conflicts.length > 0}>
                    {name}
                    {conflicts.length > 0 ? ' · Booked' : ''}
                  </option>
                ))}
              </select>
            </label>
            {query.data.crews.some(({ conflicts }) => conflicts.length > 0) && (
              <ul aria-label="Conflicting crew bookings">
                {query.data.crews.flatMap(({ id, name, conflicts }) =>
                  conflicts.map(({ startsAt, endsAt }, index) => (
                    <li key={id + '-' + index}>
                      {name} · <time>{startsAt}</time> to <time>{endsAt}</time>
                    </li>
                  )),
                )}
              </ul>
            )}
            <label>
              Crew notes <textarea name="notes" maxLength={2000} />
            </label>
            <button
              type="submit"
              disabled={!query.data.crews.some(({ conflicts }) => conflicts.length === 0)}
            >
              Confirm schedule
            </button>
          </fieldset>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
