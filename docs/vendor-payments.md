# Vendor Payments

Vendor payments in Field Pro: bring vendor invoices in from a spreadsheet,
group approved invoices into pay runs, and track what each vendor has been
paid. Everything here reuses the existing AP workflow, three-way match,
lien-release tracking, and gated payments rail — nothing is rebuilt.

## 1. Spreadsheet invoice intake

Upload or paste a UTF-8 CSV with a header row. Columns:

| Column | Required | Notes |
| --- | --- | --- |
| `vendor_name` | yes | Vendor as entered on the invoice |
| `amount` | yes | Decimal dollars as entered (for example `1234.56`); parsed exactly to cents |
| `invoice_number` | no | Used for duplicate detection |
| `po_reference` | no | Matched exactly to a supplier order reference |
| `job_number` | no | Matched exactly to a job number |
| `cost_code` | no | Carried onto the AP invoice |
| `currency` | no | 3-letter code; blank means USD (the AP invoice default) |
| `due_on` | no | Date like `2026-12-15` |

**Preview creates nothing.** Every row is validated and matched to POs/jobs
with plain reasons:

- Blocking exceptions: missing vendor or amount (named missing, never $0),
  unparsable amount, duplicate (same vendor + invoice number + amount as an
  existing AP invoice, or repeated in the file), unmatched PO reference,
  unmatched job number, vendor that does not match the PO supplier, job that
  disagrees with the PO's job.
- Warning flags: the amount differs from the matched PO total. The invoice
  can still be captured; three-way match still gates approval.

**Confirm** stores the intake run and every row (raw values, errors,
warnings, matched PO/job) and creates AP invoices in `captured` status with
source `vendor_intake` for valid rows only. Nothing is auto-approved —
approval stays in Payables, and the three-way-match gate still applies.

API: `POST /v1/vendor-payments/intake/preview`,
`POST /v1/vendor-payments/intake/confirm`,
`GET /v1/vendor-payments/intakes`, `GET /v1/vendor-payments/intakes/:id`.

## 2. Payment batches

A batch is one pay run over **approved** AP invoices:

1. Create a draft batch (label, optional pay-on date). Creating a batch
   moves no money.
2. Add approved invoices explicitly. Only `approved` invoices in the batch
   currency can join; an invoice already in another open (draft/approved)
   batch is refused. Totals are sums of stored invoice amounts only.
3. Approve the batch (finance decision). Approving moves no money.
4. Record payment, or ask the provider to pay (see section 4).

Each batch shows per-vendor statements (invoices + subtotal per vendor).
Recording payment marks every invoice `payment_recorded` in one transaction
with the same three-way-match gate and job-cost booking as recording payment
on a single invoice, and writes a remittance reference per item
(`BATCH-LABEL/INVOICE-NUMBER`). If any invoice fails the gate, nothing is
recorded.

API: `GET/POST /v1/vendor-payments/batches`,
`GET /v1/vendor-payments/batches/:id`,
`POST .../items`, `POST .../items/remove`, `POST .../approve`,
`POST .../record`, `POST .../cancel`, `POST .../payout`.

## 3. Vendor payment tracking

Per-vendor paid/pending history computed from stored AP invoices:

- Pending = approved, not yet recorded. Recorded = payment recorded.
- Lien-waiver state rides on each payment: a received/verified waiver
  linked to the invoice shows as on file; a recorded payment with none is
  flagged "No lien waiver on file" (document tracking, not legal advice).
- Batch remittance references show beside the invoices they paid.

API: `GET /v1/vendor-payments/vendors`,
`GET /v1/vendor-payments/vendor-detail?vendorName=...`.

## 4. Payout execution stays gated

Actual money movement needs a regulated provider (Stripe Connect or Dwolla)
connected by the owner — see the payments rail in Integrations
(`PAYMENTS_PROVIDER` + credentials). Until then:

- `POST /v1/vendor-payments/batches/:id/payout` returns the honest gated
  state (`not_connected` or `blocked`) and changes nothing.
- Batch `recorded_via` stays `recorded_by_hand`. `provider` is never set
  until the rail is live, so "recorded" and "paid via provider" never blur.
- No fake "paid" states anywhere.

## Permissions

Reuses existing AP/payout permissions: intake and batch edits need
`ap:write`, batch approve/record need `ap:approve`, payout needs
`payout:manage`, reads need `ap:read`.

## Data

Migration `0138_vendor_payments`: `vendor_invoice_intakes`,
`vendor_invoice_intake_rows`, `vendor_payment_batches`,
`vendor_payment_batch_items`, plus `vendor_intake` added to the
`ap_invoices.source` check. All tables are tenant-scoped with RLS.
