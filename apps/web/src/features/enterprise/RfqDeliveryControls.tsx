'use client';

import {
  RfqDeliveryList,
  SendReviewedRfq,
  type RfqDeliveryState,
  type RfqInvitation,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';

type Invitation = z.infer<typeof RfqInvitation>;

export const rfqDeliveryLabels: Record<z.infer<typeof RfqDeliveryState>, string> = {
  queued: 'Queued',
  processing: 'Processing',
  confirmed: 'Accepted by mail service',
  failed: 'Delivery failed',
  unknown: 'Delivery outcome unknown',
  not_connected: 'Mail service disconnected',
};

export function RfqDeliveryControls({
  path,
  packageRevision,
  invitations,
  eligibleIds,
  keyPrefix,
  onRefresh,
}: {
  path: string;
  packageRevision: number;
  invitations: Invitation[];
  eligibleIds: string[];
  keyPrefix: readonly unknown[];
  onRefresh: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [errors, setErrors] = useState<string[]>([]);
  const attempt = useRef<{ key: string; requestId: string } | null>(null);
  const query = useQuery({
    queryKey: [...keyPrefix, 'deliveries'],
    queryFn: () => api.get(path, { schema: RfqDeliveryList }),
    refetchInterval: (state) =>
      state.state.data?.items.some(
        (row) => row.delivery === 'queued' || row.delivery === 'processing',
      )
        ? 2_000
        : false,
  });
  const send = useMutation({
    mutationFn: (input: z.infer<typeof SendReviewedRfq>) =>
      api.post(path, input, { ifMatch: packageRevision, schema: RfqDeliveryList }),
    onSuccess: async () => {
      await query.refetch();
    },
  });
  const deliveries = new Map(query.data?.items.map((row) => [row.invitationId, row]));
  const firstSend = invitations.filter(({ id }) => eligibleIds.includes(id) && !deliveries.has(id));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (send.isPending || !query.isSuccess) return;
    const form = event.currentTarget;
    const invitationIds = new FormData(form).getAll('recipient').map(String).sort();
    const key = JSON.stringify([packageRevision, invitationIds]);
    if (attempt.current?.key !== key) attempt.current = { key, requestId: crypto.randomUUID() };
    setErrors([]);
    try {
      await send.mutateAsync(
        SendReviewedRfq.parse({ invitationIds, clientRequestId: attempt.current.requestId }),
      );
      form.reset();
    } catch (cause) {
      const details = isApiError(cause)
        ? cause.problem.errors?.map((issue) => issue.message)
        : undefined;
      setErrors(
        details?.length
          ? details
          : [
              cause instanceof z.ZodError
                ? 'Select at least one eligible recipient.'
                : errorHint(cause),
            ],
      );
      if (isApiError(cause) && (cause.status === 412 || cause.status === 409)) await onRefresh();
    }
  }
  return (
    <section aria-label="RFQ secure delivery" className="enterprise-stack">
      <h5>Send reviewed RFQ</h5>
      {query.isPending && <p role="status">Loading delivery status…</p>}
      {query.isError && (
        <div>
          <p role="alert">{errorHint(query.error)}</p>
          <button type="button" onClick={() => void query.refetch()}>
            Retry delivery status
          </button>
        </div>
      )}
      {query.isSuccess && firstSend.length > 0 && (
        <form
          aria-label="Send one private link to each selected recipient"
          className="enterprise-form"
          onSubmit={(event) => void submit(event)}
        >
          <fieldset>
            <legend>Qualified recipients</legend>
            {firstSend.map(({ id, name, recipientEmail }) => (
              <label key={id}>
                <input type="checkbox" name="recipient" value={id} /> {name} · {recipientEmail}
              </label>
            ))}
          </fieldset>
          <button type="submit" disabled={send.isPending}>
            {send.isPending ? 'Queueing…' : 'Send private RFQ links'}
          </button>
        </form>
      )}
      {query.isSuccess && !firstSend.length && !deliveries.size && (
        <p>Save eligible recipient invitations to send this issue.</p>
      )}
      {deliveries.size > 0 && (
        <ul aria-label="RFQ delivery receipts">
          {invitations.flatMap(({ id, name }) => {
            const receipt = deliveries.get(id);
            return receipt ? (
              <li key={id}>
                {name} · {rfqDeliveryLabels[receipt.delivery]}
              </li>
            ) : (
              []
            );
          })}
        </ul>
      )}
      {!!errors.length && (
        <ul role="alert">
          {errors.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
