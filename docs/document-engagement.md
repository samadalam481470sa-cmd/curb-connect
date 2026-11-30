# Document engagement tracking + milestone payments

Customer view links for invoices, proposals and estimates record when the customer opened
the document, clicked through from email, and signed it (typed-name attestation — the same
pattern as change orders; no e-sign provider is connected and none is claimed). Milestone
payments tie contractor-entered amounts and due dates to a job's schedule milestones.

## How view links work

- Sending an invoice or proposal creates a tracked view link automatically; staff can also
  create/re-issue one (`POST /v1/invoices/:id/view-link`, `POST /v1/proposals/:id/view-link`,
  `POST /v1/estimates/:id/view-link`) and revoke it (`POST /v1/document-links/:id/revoke`).
- The link is a 32-byte random token. Only its SHA-256 is the lookup key; the token itself is
  sealed with `SESSION_SECRET` so email workers can rebuild the link (same pattern as
  job-status links). Links expire after 90 days by default (max 365).
- The customer page is `/view#t=<token>` — the token rides in the fragment so it never
  reaches server logs. `POST /v1/portal/document` records the open and returns the document
  summary; unknown, revoked and expired links are the same 404.
- The email call-to-action goes through `GET /v1/portal/document/click?t=<token>`, which
  records the click and redirects to the view page. Invalid tokens redirect to `/view`
  without a token — the redirect never reveals whether a token exists.
- A proposal that was only `sent` flips to `viewed` on its first recorded open. The first
  open also notifies the member who sent the document (in-app, deduped).

## Honest limits

- An open counts only when the customer actually visited the view link. Email open pixels
  are blocked by many mail clients, so this feature never infers an open from email
  delivery — "Not opened yet" means no visit was recorded, not that the customer ignored it.
- Email delivery itself stays mailer-gated: until the mailer is connected, the view link
  still works when shared by copy/paste, and the email task records its honest
  not-connected outcome.

## Signing

- `POST /v1/portal/document/sign` (customer, from the link), `POST /v1/invoices/:id/sign`,
  `POST /v1/estimates/:id/sign` (staff recording the customer's signature), and the optional
  `signature` on proposal accept all record a typed-name attestation: a signature envelope
  (`provider: internal`, status `completed`) with `signed`/`completed` events and the
  SHA-256 of the exact document terms. The typed signature must match the signer name.
- `signedAt` is set only when the customer actually signed. Proposal accept stamps
  `proposal_selections.signed_at`/`signer_name`/`document_sha256` and the version hash.

## Milestone payments

- `milestone_payments` rows belong to a job and can link a schedule task (milestone), a
  draw request, a progress-billing application and/or an invoice. Every link is validated
  to belong to the caller's org (and the same job where it has one).
- Amounts and due dates are contractor-entered; `null` means not entered yet and is shown
  as "Insufficient data" — never $0. List totals sum entered amounts only.
- Routes: `GET/POST /v1/job-cost/milestone-payments?jobId=…`,
  `PATCH /v1/job-cost/milestone-payments/:id` (`draw:read`/`draw:write`; marking paid needs
  `draw:approve`, like paying a draw). `paidAt` is set when status becomes `paid`.
- The homeowner portal job-status response carries a `payments` block next to the schedule
  milestones, and the Job Cost screen manages the schedule.

## Migration

`0134_document_engagement` (journal idx 134): adds `invoice_viewed` to the
`notification_category` enum, creates `document_engagements` and `milestone_payments`
(tenant RLS via `fieldline_enable_tenant_rls`, composite org FKs), and adds
`signed_at`/`signer_name`/`document_sha256` to `proposal_selections`.
