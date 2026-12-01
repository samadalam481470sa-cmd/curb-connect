'use client';

// Vendor Payments: spreadsheet invoice intake (preview every row with its
// exceptions before anything is created; confirm creates captured AP
// invoices for valid rows only — nothing auto-approved), payment batches
// that group approved AP invoices into pay runs with per-vendor statements
// and remittance references, and per-vendor payment tracking with
// lien-waiver state. Recording a batch payment records what you did by
// hand; paying through a provider stays gated until a regulated provider
// is connected, and the screen says so plainly. "Recorded" and "paid via
// provider" are never shown as the same thing.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  VENDOR_BATCH_STATUS_LABELS,
  type VendorIntakePreview,
  type VendorPaymentBatchDetail,
} from '@fieldline/contracts';
import { z } from 'zod';
import { ErrorNotice, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint } from '../../lib/api';
import { orgKey, useApi, useSession } from '../../lib/session';
import { dateOnly, money, prettyStatus } from '../builderOps/shared';
import { INTAKE_SAMPLE_CSV, amountLabel, recordedViaLabel, waiverFlagLabel } from './vendorPayments';

const ApInvoice = z.object({
  id: z.string(),
  vendorName: z.string(),
  invoiceNumber: z.string().nullable(),
  amountMinor: z.number(),
  currency: z.string(),
  dueOn: z.string().nullable(),
  status: z.string(),
});
const ApList = z.object({ items: z.array(ApInvoice) });

export function VendorPaymentsView() {
  return (
    <RouteGate routeId="vendorPayments">
      <Content />
    </RouteGate>
  );
}

function Content() {
  const session = useSession();
  const { api, endpoints } = useApi();
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const canWrite = session.check('ap:write').allowed;
  const canApprove = session.check('ap:approve').allowed;
  const canPayout = session.check('payout:manage').allowed;

  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<VendorIntakePreview | null>(null);
  const [batchId, setBatchId] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newPayOn, setNewPayOn] = useState('');
  const [picked, setPicked] = useState<Record<string, boolean>>({});

  const rail = useQuery({
    queryKey: orgKey(session.orgId, 'vendorPayments', 'rail'),
    queryFn: () => endpoints.paymentsRailStatus(),
  });
  const intakes = useQuery({
    queryKey: orgKey(session.orgId, 'vendorPayments', 'intakes'),
    queryFn: () => endpoints.vendorIntakes(),
  });
  const batches = useQuery({
    queryKey: orgKey(session.orgId, 'vendorPayments', 'batches'),
    queryFn: () => endpoints.vendorBatches(),
  });
  const batch = useQuery({
    queryKey: orgKey(session.orgId, 'vendorPayments', 'batch', batchId),
    queryFn: () => endpoints.vendorBatch(batchId),
    enabled: Boolean(batchId),
  });
  const approved = useQuery({
    queryKey: orgKey(session.orgId, 'vendorPayments', 'approved'),
    queryFn: () => api.get('/v1/job-cost/ap-invoices?status=approved', { schema: ApList }),
  });
  const vendors = useQuery({
    queryKey: orgKey(session.orgId, 'vendorPayments', 'vendors'),
    queryFn: () => endpoints.vendorPaymentVendors(),
  });
  const vendorDetail = useQuery({
    queryKey: orgKey(session.orgId, 'vendorPayments', 'vendor', vendorName),
    queryFn: () => endpoints.vendorPaymentDetail(vendorName),
    enabled: Boolean(vendorName),
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: orgKey(session.orgId, 'vendorPayments') });
  const onError = (cause: unknown) => setError(errorHint(cause));
  const onDone = (message: string) => {
    setError('');
    setNote(message);
    refresh();
  };

  const runPreview = useMutation({
    mutationFn: () => endpoints.vendorIntakePreview({ csv: csvText, fileName: fileName || null }),
    onSuccess: (data) => {
      setError('');
      setPreview(data);
      setNote(
        `Preview ready: ${data.validCount} row(s) can be created, ${data.exceptionCount} row(s) have exceptions. Nothing has been created yet.`,
      );
    },
    onError,
  });
  const runConfirm = useMutation({
    mutationFn: () => endpoints.vendorIntakeConfirm({ csv: csvText, fileName: fileName || null }),
    onSuccess: (data) => {
      setPreview(null);
      onDone(
        `Intake confirmed: ${data.created.length} AP invoice(s) captured, ${data.skipped.length} row(s) skipped with reasons. Captured invoices still need approval in Payables.`,
      );
    },
    onError,
  });
  const createBatch = useMutation({
    mutationFn: () =>
      endpoints.vendorCreateBatch({ label: newLabel, payOn: newPayOn || null }),
    onSuccess: (data: VendorPaymentBatchDetail) => {
      setBatchId(data.id);
      setNewLabel('');
      setNewPayOn('');
      onDone('Draft batch created. Add approved invoices, then approve the batch. Creating a batch moves no money.');
    },
    onError,
  });
  const addItems = useMutation({
    mutationFn: () =>
      endpoints.vendorBatchAddItems(batchId, {
        apInvoiceIds: Object.keys(picked).filter((id) => picked[id]),
      }),
    onSuccess: () => {
      setPicked({});
      onDone('Invoices added to the batch. Totals come from the stored invoice amounts.');
    },
    onError,
  });
  const removeItem = useMutation({
    mutationFn: (apInvoiceId: string) => endpoints.vendorBatchRemoveItem(batchId, { apInvoiceId }),
    onSuccess: () => onDone('Invoice removed from the batch.'),
    onError,
  });
  const approveBatch = useMutation({
    mutationFn: () => endpoints.vendorBatchApprove(batchId),
    onSuccess: () => onDone('Batch approved. Approving moves no money — record payment or pay through the provider next.'),
    onError,
  });
  const recordBatch = useMutation({
    mutationFn: () => endpoints.vendorBatchRecord(batchId),
    onSuccess: () =>
      onDone('Payment recorded for every invoice in this batch, with a remittance reference on each. This records what you paid by hand; no provider moved money.'),
    onError,
  });
  const cancelBatch = useMutation({
    mutationFn: () => endpoints.vendorBatchCancel(batchId),
    onSuccess: () => onDone('Batch cancelled. Its invoices stay approved and can join another batch.'),
    onError,
  });
  const payoutBatch = useMutation({
    mutationFn: () => endpoints.vendorBatchPayout(batchId),
    onSuccess: (data) => {
      setError('');
      setNote(data.message);
    },
    onError,
  });

  const detail = batch.data;
  const inBatch = new Set((detail?.items ?? []).map((i) => i.apInvoiceId));

  return (
    <div>
      <PageHeader
        title="Vendor Payments"
        description="Bring vendor invoices in from a spreadsheet, group approved invoices into pay runs, and track what each vendor has been paid."
      />
      {error ? <ErrorNotice error={new Error(error)} title="Vendor Payments" /> : null}
      {note ? <p role="status">{note}</p> : null}

      <section aria-label="Payments provider status">
        <h2>Payments provider</h2>
        {rail.isLoading ? (
          <p>Loading…</p>
        ) : rail.isError || !rail.data ? (
          <p>Provider status could not be loaded.</p>
        ) : (
          <p>
            {rail.data.state === 'connected'
              ? 'Provider credentials are set. Payouts still report honestly until the payout wiring and compliance checks are finished.'
              : 'No payments provider is connected, so no money moves through Field Pro. You can still approve invoices and record payments by hand.'}{' '}
            {rail.data.message}
          </p>
        )}
      </section>

      <section aria-label="Spreadsheet invoice intake">
        <h2>Spreadsheet invoice intake</h2>
        <p>
          Paste a vendor invoice spreadsheet as CSV (or choose a .csv file). Columns:{' '}
          vendor_name, invoice_number, po_reference, job_number, cost_code, amount, currency,
          due_on. Amount is decimal dollars as entered. Preview shows every row with its
          exceptions before anything is created. Confirm creates captured AP invoices for valid
          rows only — nothing is auto-approved.
        </p>
        <pre>{INTAKE_SAMPLE_CSV}</pre>
        <label>
          Choose a .csv file
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={!canWrite}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setFileName(file.name);
              void file.text().then((text) => {
                setCsvText(text);
                setPreview(null);
              });
            }}
          />
        </label>
        <label>
          Or paste CSV text
          <textarea
            value={csvText}
            disabled={!canWrite}
            rows={8}
            onChange={(e) => {
              setCsvText(e.target.value);
              setPreview(null);
            }}
          />
        </label>
        <div>
          <button type="button" disabled={!canWrite || !csvText.trim() || runPreview.isPending} onClick={() => runPreview.mutate()}>
            {runPreview.isPending ? 'Checking…' : 'Preview rows'}
          </button>
          <button
            type="button"
            disabled={!canWrite || !preview || preview.validCount === 0 || runConfirm.isPending}
            onClick={() => runConfirm.mutate()}
          >
            {runConfirm.isPending ? 'Creating…' : 'Confirm — create valid rows'}
          </button>
        </div>
        {preview ? (
          <div>
            <p>
              {preview.validCount} valid · {preview.exceptionCount} with exceptions. Valid rows
              become captured AP invoices. Rows with exceptions are skipped with the reasons
              below.
            </p>
            <table>
              <thead>
                <tr>
                  <th>Line</th>
                  <th>Vendor</th>
                  <th>Invoice</th>
                  <th>Amount</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td>{r.values['vendor_name'] || '—'}</td>
                    <td>{r.values['invoice_number'] || '—'}</td>
                    <td>{r.parsed ? money(r.parsed.amountMinor, r.parsed.currency) : 'Amount missing'}</td>
                    <td>
                      {r.valid ? 'Ready to create' : 'Skipped'}
                      {r.errors.map((msg) => (
                        <div key={msg}>{msg}</div>
                      ))}
                      {r.warnings.map((msg) => (
                        <div key={msg}>Flag: {msg}</div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <h3>Past intakes</h3>
        {intakes.isLoading ? (
          <p>Loading…</p>
        ) : intakes.isError ? (
          <p>Intakes could not be loaded.</p>
        ) : !intakes.data?.items.length ? (
          <p>No intakes yet. Preview a spreadsheet above to start.</p>
        ) : (
          <ul>
            {intakes.data.items.map((i) => (
              <li key={i.id}>
                {i.fileName || 'Pasted CSV'} — {i.createdCount} created, {i.skippedCount} skipped
                of {i.rowCount} row(s), {dateOnly(i.confirmedAt)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Payment batches">
        <h2>Payment batches</h2>
        <p>
          A batch groups approved AP invoices into one pay run. Totals come from the stored
          invoice amounts. Approving a batch moves no money. Recording payment marks each
          invoice paid-by-hand with a remittance reference.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createBatch.mutate();
          }}
        >
          <label>
            Batch label
            <input value={newLabel} disabled={!canWrite} onChange={(e) => setNewLabel(e.target.value)} required />
          </label>
          <label>
            Pay on (optional)
            <input type="date" value={newPayOn} disabled={!canWrite} onChange={(e) => setNewPayOn(e.target.value)} />
          </label>
          <button type="submit" disabled={!canWrite || !newLabel.trim() || createBatch.isPending}>
            Create draft batch
          </button>
        </form>
        {batches.isLoading ? (
          <p>Loading…</p>
        ) : batches.isError ? (
          <p>Batches could not be loaded.</p>
        ) : !batches.data?.items.length ? (
          <p>No batches yet.</p>
        ) : (
          <ul>
            {batches.data.items.map((b) => (
              <li key={b.id}>
                <button type="button" onClick={() => setBatchId(b.id)}>
                  {b.label}
                </button>{' '}
                — {VENDOR_BATCH_STATUS_LABELS[b.status]}, {b.itemCount} invoice(s),{' '}
                {money(b.totalMinor, b.currency)}
                {b.payOn ? `, pay on ${b.payOn}` : ''} · {recordedViaLabel(b.recordedVia)}
              </li>
            ))}
          </ul>
        )}
        {batchId ? (
          batch.isLoading ? (
            <p>Loading batch…</p>
          ) : batch.isError || !detail ? (
            <p>Batch could not be loaded.</p>
          ) : (
            <div>
              <h3>
                {detail.label} — {VENDOR_BATCH_STATUS_LABELS[detail.status]}
              </h3>
              <p>
                Total {money(detail.totalMinor, detail.currency)} · {detail.itemCount} invoice(s) ·{' '}
                {recordedViaLabel(detail.recordedVia)}
              </p>
              {detail.statements.length ? (
                <div>
                  <h4>Vendor statements</h4>
                  <ul>
                    {detail.statements.map((s) => (
                      <li key={s.vendorName}>
                        {s.vendorName}: {s.itemCount} invoice(s), {money(s.subtotalMinor, detail.currency)}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {detail.items.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>Vendor</th>
                      <th>Invoice</th>
                      <th>Amount</th>
                      <th>Remittance</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {detail.items.map((item) => (
                      <tr key={item.id}>
                        <td>{item.vendorName}</td>
                        <td>{item.invoiceNumber || '—'}</td>
                        <td>{money(item.amountMinor, detail.currency)}</td>
                        <td>{item.remittanceReference || 'Not recorded yet'}</td>
                        <td>
                          {detail.status === 'draft' ? (
                            <button type="button" disabled={!canWrite} onClick={() => removeItem.mutate(item.apInvoiceId)}>
                              Remove
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p>No invoices in this batch yet.</p>
              )}
              {detail.status === 'draft' ? (
                <div>
                  <h4>Add approved invoices</h4>
                  {approved.isLoading ? (
                    <p>Loading approved invoices…</p>
                  ) : approved.isError ? (
                    <p>Approved invoices could not be loaded.</p>
                  ) : !approved.data?.items.filter((i) => !inBatch.has(i.id)).length ? (
                    <p>No approved invoices waiting. Approve invoices in Payables first.</p>
                  ) : (
                    <div>
                      {approved.data.items
                        .filter((i) => !inBatch.has(i.id))
                        .map((inv) => (
                          <label key={inv.id}>
                            <input
                              type="checkbox"
                              checked={Boolean(picked[inv.id])}
                              disabled={!canWrite}
                              onChange={(e) => setPicked((p) => ({ ...p, [inv.id]: e.target.checked }))}
                            />{' '}
                            {inv.vendorName} {inv.invoiceNumber || ''} — {money(inv.amountMinor, inv.currency)}
                            {inv.dueOn ? `, due ${inv.dueOn}` : ''}
                          </label>
                        ))}
                      <button
                        type="button"
                        disabled={!canWrite || !Object.values(picked).some(Boolean) || addItems.isPending}
                        onClick={() => addItems.mutate()}
                      >
                        Add selected to batch
                      </button>
                    </div>
                  )}
                </div>
              ) : null}
              <div>
                {detail.status === 'draft' ? (
                  <button type="button" disabled={!canApprove || approveBatch.isPending} onClick={() => approveBatch.mutate()}>
                    Approve batch
                  </button>
                ) : null}
                {detail.status === 'approved' ? (
                  <>
                    <button type="button" disabled={!canApprove || recordBatch.isPending} onClick={() => recordBatch.mutate()}>
                      Record payment (by hand)
                    </button>
                    <button type="button" disabled={!canPayout || payoutBatch.isPending} onClick={() => payoutBatch.mutate()}>
                      Pay through provider
                    </button>
                  </>
                ) : null}
                {detail.status === 'draft' || detail.status === 'approved' ? (
                  <button type="button" disabled={!canWrite || cancelBatch.isPending} onClick={() => cancelBatch.mutate()}>
                    Cancel batch
                  </button>
                ) : null}
              </div>
            </div>
          )
        ) : null}
      </section>

      <section aria-label="Vendor payment tracking">
        <h2>Vendor payment tracking</h2>
        <p>
          Paid and pending totals come from your stored AP invoices. A recorded payment with no
          received or verified lien waiver on file is flagged plainly.
        </p>
        {vendors.isLoading ? (
          <p>Loading…</p>
        ) : vendors.isError ? (
          <p>Vendor tracking could not be loaded.</p>
        ) : !vendors.data?.items.length ? (
          <p>No vendor invoices yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Vendor</th>
                <th>Pending</th>
                <th>Recorded</th>
                <th>Last recorded</th>
                <th>Waivers</th>
              </tr>
            </thead>
            <tbody>
              {vendors.data.items.map((v) => (
                <tr key={v.vendorName}>
                  <td>
                    <button type="button" onClick={() => setVendorName(v.vendorName)}>
                      {v.vendorName}
                    </button>
                  </td>
                  <td>
                    {v.pendingCount} · {money(v.pendingMinor, v.currency)}
                  </td>
                  <td>
                    {v.recordedCount} · {money(v.recordedMinor, v.currency)}
                  </td>
                  <td>{dateOnly(v.lastRecordedAt)}</td>
                  <td>{v.missingWaiverCount > 0 ? `${v.missingWaiverCount} missing` : 'On file'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {vendorName ? (
          vendorDetail.isLoading ? (
            <p>Loading vendor…</p>
          ) : vendorDetail.isError || !vendorDetail.data ? (
            <p>Vendor detail could not be loaded.</p>
          ) : (
            <div>
              <h3>{vendorDetail.data.vendorName}</h3>
              <table>
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Amount</th>
                    <th>Status</th>
                    <th>Lien waiver</th>
                    <th>Remittance</th>
                  </tr>
                </thead>
                <tbody>
                  {vendorDetail.data.invoices.map((inv) => (
                    <tr key={inv.apInvoiceId}>
                      <td>{inv.invoiceNumber || '—'}</td>
                      <td>{amountLabel(inv.amountMinor, inv.currency)}</td>
                      <td>{prettyStatus(inv.status)}</td>
                      <td>
                        {waiverFlagLabel(inv.waiverFlag)}
                        {inv.lienWaiver ? ` (${prettyStatus(inv.lienWaiver.kind)}, ${inv.lienWaiver.status})` : ''}
                      </td>
                      <td>{inv.remittanceReference || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : null}
      </section>
    </div>
  );
}
