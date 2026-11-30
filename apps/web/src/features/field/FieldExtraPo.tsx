'use client';

// Extra purchase order from the field: pick the job, enter the items actually
// needed on site, send for approval. The request lands in the same requisition
// system the office uses (submitted status, approve → draft PO). Writes go
// through the offline outbox: with no signal the order is saved on this device
// and sent when the connection returns. Blank prices stay missing.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ErrorNotice } from '../../components/common';
import { errorHint } from '../../lib/api';
import { submitOrQueue } from '../../lib/offline/fieldWrites';
import { useSyncedList } from '../../lib/offline/useSyncedList';
import { orgKey, useApi, useSession } from '../../lib/session';
import { FIELD_LABELS, prettyStatus, type UiLang } from '../builderOps/shared';
import { buildFieldPoBody, fieldPoTotalMinor, type FieldPoRow } from './fieldPo';

interface JobRow {
  id: string;
  number: string;
  title: string;
}

const Requisition = z.object({
  id: z.string(),
  jobNumber: z.string(),
  jobTitle: z.string(),
  status: z.string(),
  totalMinor: z.number().int().nullable(),
  requesterUserId: z.string().nullable(),
  createdAt: z.string(),
});
const RequisitionList = z.object({ items: z.array(Requisition) });

const emptyRow = (): FieldPoRow => ({ label: '', quantity: '', unit: '', price: '' });

export function FieldExtraPo({ lang }: { lang: UiLang }) {
  const session = useSession();
  const { api } = useApi();
  const queryClient = useQueryClient();
  const L = FIELD_LABELS[lang];
  const canWrite = session.can('requisition:write');
  const scope = { userId: session.me.user.id, orgId: session.orgId };

  const [jobId, setJobId] = useState('');
  const [rows, setRows] = useState<FieldPoRow[]>([emptyRow()]);
  const [supplierName, setSupplierName] = useState('');
  const [neededBy, setNeededBy] = useState('');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');
  const [queuedNote, setQueuedNote] = useState('');
  const [sentNote, setSentNote] = useState('');

  const jobs = useSyncedList<JobRow>('jobs', '/v1/jobs');
  const mine = useQuery({
    queryKey: orgKey(session.orgId, 'field', 'my-requisitions'),
    queryFn: () => api.get('/v1/requisitions', { schema: RequisitionList }),
    enabled: session.can('requisition:read'),
  });
  const myRequests = (mine.data?.items ?? [])
    .filter((r) => r.requesterUserId === session.me.user.id)
    .slice(0, 5);

  const send = useMutation({
    mutationFn: () => {
      const built = buildFieldPoBody({ jobId, rows, supplierName, neededBy, note });
      if ('error' in built) {
        throw new Error(built.error === 'pick_job' ? L.pickJobFirst : L.addOneItem);
      }
      const path = '/v1/requisitions/field-extra';
      return submitOrQueue({
        scope,
        kind: 'field_extra_po',
        label: L.extraPo,
        method: 'POST',
        path,
        body: built.body,
        send: (idempotencyKey) => api.post(path, built.body, { schema: Requisition, idempotencyKey }),
      });
    },
    onSuccess: (r) => {
      setFormError('');
      setQueuedNote(r.queued ? L.queuedNote : '');
      setSentNote(r.queued ? '' : L.sentForApproval);
      setRows([emptyRow()]);
      setNote('');
      void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'field') });
      void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'requisitions') });
    },
  });

  const updateRow = (index: number, patch: Partial<FieldPoRow>) =>
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  const preview = buildFieldPoBody({ jobId: jobId || 'x', rows, supplierName, neededBy, note });
  const previewTotal = 'body' in preview ? fieldPoTotalMinor(preview.body.items) : null;

  return (
    <section className="web-card" aria-label={L.extraPo}>
      <h2>{L.extraPo}</h2>
      <p className="web-muted" style={{ margin: '0 0 12px' }}>
        {L.extraPoIntro}
      </p>
      {canWrite ? (
        <div style={{ display: 'grid', gap: 12 }}>
          <label>
            {L.job}
            <select
              value={jobId}
              onChange={(e) => setJobId(e.target.value)}
              style={{ minHeight: 48, width: '100%' }}
            >
              <option value="">—</option>
              {(jobs.data ?? []).map((j) => (
                <option key={j.id} value={j.id}>
                  {j.number} · {j.title}
                </option>
              ))}
            </select>
          </label>
          {rows.map((row, i) => (
            <fieldset key={i} style={{ border: '1px solid var(--cc-border, #ccc)', padding: 12 }}>
              <legend>
                {L.itemName} {i + 1}
              </legend>
              <div style={{ display: 'grid', gap: 8 }}>
                <input
                  aria-label={`${L.itemName} ${i + 1}`}
                  placeholder={L.itemName}
                  value={row.label}
                  onChange={(e) => updateRow(i, { label: e.target.value })}
                  style={{ minHeight: 48, width: '100%' }}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    aria-label={L.quantity}
                    placeholder={L.quantity}
                    inputMode="decimal"
                    value={row.quantity}
                    onChange={(e) => updateRow(i, { quantity: e.target.value })}
                    style={{ minHeight: 48, flex: 1 }}
                  />
                  <input
                    aria-label={L.unit}
                    placeholder={L.unit}
                    value={row.unit}
                    onChange={(e) => updateRow(i, { unit: e.target.value })}
                    style={{ minHeight: 48, flex: 1 }}
                  />
                </div>
                <input
                  aria-label={L.unitPriceOptional}
                  placeholder={L.unitPriceOptional}
                  inputMode="decimal"
                  value={row.price}
                  onChange={(e) => updateRow(i, { price: e.target.value })}
                  style={{ minHeight: 48, width: '100%' }}
                />
                {row.label.trim() && !row.price.trim() ? (
                  <p className="web-muted" style={{ margin: 0 }}>
                    {L.priceMissing}
                  </p>
                ) : null}
                {rows.length > 1 ? (
                  <button
                    type="button"
                    className="cc-btn"
                    style={{ minHeight: 48 }}
                    onClick={() => setRows((prev) => prev.filter((_, x) => x !== i))}
                  >
                    {L.removeItem}
                  </button>
                ) : null}
              </div>
            </fieldset>
          ))}
          <button
            type="button"
            className="cc-btn"
            style={{ minHeight: 48 }}
            onClick={() => setRows((prev) => [...prev, emptyRow()])}
          >
            {L.addItem}
          </button>
          <label>
            {L.supplierOptional}
            <input
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              style={{ minHeight: 48, width: '100%' }}
            />
          </label>
          <label>
            {L.neededBy}
            <input
              type="date"
              value={neededBy}
              onChange={(e) => setNeededBy(e.target.value)}
              style={{ minHeight: 48, width: '100%' }}
            />
          </label>
          <label>
            {L.note}
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              style={{ minHeight: 48, width: '100%' }}
            />
          </label>
          {previewTotal !== null ? (
            <p className="web-muted" style={{ margin: 0 }}>
              {L.totalPricedLines}: ${(previewTotal / 100).toFixed(2)}
            </p>
          ) : null}
          <button
            type="button"
            className="cc-btn cc-btn--primary"
            style={{ minHeight: 48, width: '100%' }}
            disabled={send.isPending}
            onClick={() => {
              const built = buildFieldPoBody({ jobId, rows, supplierName, neededBy, note });
              if ('error' in built) {
                setFormError(built.error === 'pick_job' ? L.pickJobFirst : L.addOneItem);
                return;
              }
              setFormError('');
              send.mutate();
            }}
          >
            {L.sendForApproval}
          </button>
          {formError ? (
            <p className="web-error" role="alert">
              {formError}
            </p>
          ) : null}
          {send.error ? (
            <p className="web-error" role="alert">
              {errorHint(send.error)}
            </p>
          ) : null}
          {queuedNote ? (
            <p className="web-muted" role="status">
              {queuedNote}
            </p>
          ) : null}
          {sentNote ? (
            <p className="web-muted" role="status">
              {sentNote}
            </p>
          ) : null}
        </div>
      ) : null}

      {session.can('requisition:read') ? (
        <div style={{ marginTop: 16 }}>
          <h3>{L.myRequests}</h3>
          {mine.error ? <ErrorNotice error={mine.error} /> : null}
          {myRequests.length === 0 && !mine.isLoading ? (
            <p className="web-muted">{L.noRequests}</p>
          ) : null}
          <div style={{ display: 'grid', gap: 8 }}>
            {myRequests.map((r) => (
              <p key={r.id} style={{ margin: 0 }}>
                {r.jobNumber} · {r.jobTitle} · {prettyStatus(r.status)}
                {r.totalMinor !== null ? ` · $${(r.totalMinor / 100).toFixed(2)}` : ` · ${L.priceMissing}`}
              </p>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
