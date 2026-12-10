'use client';

import {
  ApInvoiceListSchema,
  LinkVendorInvoice,
  VendorFinancialHistory,
  VendorInvoiceReference,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';

export function VendorFinancialRecords({
  orgId,
  vendorId,
  canLink,
}: {
  orgId: string;
  vendorId: string;
  canLink: boolean;
}) {
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const path = `/v1/enterprise/vendors/${vendorId}/financial-history`;
  const history = useQuery({
    queryKey: ['enterprise', orgId, 'vendor-financial-history', vendorId],
    queryFn: () => api.get(path, { schema: VendorFinancialHistory }),
    enabled: open,
  });
  const source = useQuery({
    queryKey: ['enterprise', orgId, 'vendor-invoice-selection'],
    queryFn: () => api.get('/v1/job-cost/ap-invoices', { schema: ApInvoiceListSchema }),
    enabled: open && editing && canLink,
  });
  const mutation = useMutation({
    mutationFn: ({
      body,
      revision,
    }: {
      body: z.infer<typeof LinkVendorInvoice>;
      revision: number;
    }) => api.post(path + '/invoices', body, { schema: VendorInvoiceReference, ifMatch: revision }),
    onSuccess: async () => {
      setEditing(false);
      setSelected('');
      await history.refetch();
    },
  });
  const linkedIds = new Set(history.data?.invoices.map(({ invoiceId }) => invoiceId));
  const options = source.data?.items.filter(({ id }) => !linkedIds.has(id)) ?? [];
  const invoice = options.find(({ id }) => id === selected);
  async function link(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!invoice || mutation.isPending) return;
    const reason = new FormData(event.currentTarget).get('reason');
    const key = JSON.stringify([invoice.id, invoice.revision, reason]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    const command = LinkVendorInvoice.safeParse({
      invoiceId: invoice.id,
      reason,
      clientRequestId: attempt.current.id,
    });
    if (!command.success) {
      setError(command.error.issues[0]?.message ?? 'Check the invoice reference.');
      return;
    }
    setError('');
    try {
      await mutation.mutateAsync({ body: command.data, revision: invoice.revision });
    } catch (cause) {
      setError(errorHint(cause));
      if (isApiError(cause) && cause.status === 412) await source.refetch();
    }
  }
  return (
    <details
      className="enterprise-panel enterprise-stack"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Vendor purchase and invoice history</summary>
      {open && history.isPending && <p role="status">Loading financial history…</p>}
      {history.isError && (
        <p role="alert">
          {errorHint(history.error)}{' '}
          <button type="button" onClick={() => void history.refetch()}>
            Retry financial history
          </button>
        </p>
      )}
      {history.isSuccess && (
        <>
          <h2>Purchase orders</h2>
          {history.data.purchaseOrders.length ? (
            <ul aria-label="Vendor purchase orders">
              {history.data.purchaseOrders.map((order) => (
                <li key={order.id}>
                  {order.title} · {order.status} · Revision {order.revision}
                </li>
              ))}
            </ul>
          ) : (
            <p>No reviewed RFQ purchase orders are linked.</p>
          )}
          <h2>Linked invoices</h2>
          {history.data.invoices.length ? (
            <ul aria-label="Vendor invoices">
              {history.data.invoices.map((entry) => (
                <li key={entry.id}>
                  {entry.invoiceNumber ?? entry.invoiceId} · {entry.status.replaceAll('_', ' ')}
                </li>
              ))}
            </ul>
          ) : (
            <p>No accounts-payable invoices are linked.</p>
          )}
          {canLink && !editing && (
            <button type="button" onClick={() => setEditing(true)}>
              Link an existing invoice
            </button>
          )}
        </>
      )}
      {editing && history.isSuccess && source.isPending && (
        <p role="status">Loading accounts-payable invoices…</p>
      )}
      {editing && source.isError && (
        <p role="alert">
          {errorHint(source.error)}{' '}
          <button type="button" onClick={() => void source.refetch()}>
            Retry invoices
          </button>
        </p>
      )}
      {editing && history.isSuccess && source.isSuccess && (
        <form aria-label="Link existing invoice" className="enterprise-stack" onSubmit={link}>
          <label>
            Invoice
            <select
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
              required
              disabled={mutation.isPending}
            >
              <option value="">Choose an accounts-payable invoice</option>
              {options.map(({ id, vendorName, invoiceNumber }) => (
                <option key={id} value={id}>
                  {invoiceNumber ?? id} · {vendorName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Verification reason{' '}
            <textarea
              name="reason"
              minLength={5}
              maxLength={500}
              required
              disabled={mutation.isPending}
            />
          </label>
          <button type="submit" disabled={!invoice || mutation.isPending}>
            Save invoice reference
          </button>
          <button
            type="button"
            disabled={mutation.isPending}
            onClick={() => {
              setEditing(false);
              setSelected('');
              setError('');
            }}
          >
            Cancel
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
