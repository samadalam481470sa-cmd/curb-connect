# Product Ledger

One budget ledger per job: the budget worksheet, versioned
estimates, and actuals together, with a dual-party approval lock,
change-order-only edits after the lock, plan-change prompts, a full
audit trail, and versioned exports. Migration
`0148_product_ledger`; UI at `/product-ledger`.

## How it works

- **Ledger + versions.** A ledger belongs to a job. Version 1 can be
  seeded from a stored estimate's current revision (studio,
  priced-engine, or plain lines — unreadable lines are skipped and
  counted, never guessed), from the job's existing job-cost budgets,
  or started empty. Lines carry a cost code, division, trade,
  quantity, unit, unit price, and amount; a missing price stays
  "Price missing" / "Insufficient data", never $0. Lines can link to
  an active plan-takeoff measurement; the quantity then comes from
  the measurement and is locked while linked.
- **Budget vs actual.** The ledger view groups the current version's
  lines by division and shows actuals from stored job-cost entries
  matched by cost code. Actuals with no matching line are shown
  separately, not hidden.
- **Dual-party approval locks the baseline.** A draft version is
  submitted, then both parties (builder and customer) approve with a
  typed-name attestation (the same pattern as change orders). Each
  approval records the signer, the time, and the SHA-256 of the exact
  version content; if the lines change, approvals against the old
  hash no longer count. When both parties have approved the current
  content, the ledger locks and the version becomes the approved
  baseline. Approving a newer version supersedes the previous one;
  the first baseline stays recorded forever and every version stays
  readable.
- **Locked lines change only via change orders.** Once locked, direct
  line edits are refused with a plain reason. A ledger change order
  carries a title, a scope/reason, and line adjustments keyed by cost
  code (delta, set amount, or quantity × unit price; new cost codes
  create lines). It is created in the existing change-order system,
  sent and signed there, and only an accepted change order can be
  applied — applying creates a new draft budget version (idempotent
  per change order). A delta on an unpriced line, or a result below
  zero, is refused with the reason named.
- **Plan-update prompts.** When a linked takeoff measurement changes
  quantity, goes inactive, or becomes unknown (or the seeded estimate
  gets a newer revision), the ledger lists the affected lines with a
  suggested change-order delta. Nothing is ever auto-adjusted.
- **Recompute.** Line costs can be recomputed from stored quantities
  (optionally refreshed from linked measurements) with
  contractor-entered unit-cost overrides per cost code. Every line
  carries a confidence label (entered / estimate / takeoff /
  missing). Preview first; apply only on an open draft.
- **Audit trail + export.** Every ledger change is written to the
  existing audit log (who, what, when, before/after) and readable
  per ledger. Any version exports as CSV (browser download) or PDF
  (packages/pdf `budget_ledger` template), labeled with the version
  number, status, and approvals.

## Endpoints (`/v1/ledger`)

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/ledgers?jobId=` | `budget_ledger:read` |
| POST | `/ledgers` | `budget_ledger:write` |
| GET | `/ledgers/:id` | `budget_ledger:read` |
| GET | `/ledgers/:id/view` | `budget_ledger:read` |
| POST | `/ledgers/:id/lines` | `budget_ledger:write` |
| PATCH | `/lines/:id` | `budget_ledger:write` |
| POST | `/ledgers/:id/lines/from-measurement` | `budget_ledger:write` |
| POST | `/ledgers/:id/submit` / `/withdraw` | `budget_ledger:write` |
| POST | `/ledgers/:id/approve` | `budget_ledger:approve` |
| GET/POST | `/ledgers/:id/change-orders` | read / write |
| POST | `/ledgers/:id/change-orders/:coId/apply` | `budget_ledger:write` |
| GET | `/ledgers/:id/plan-changes` | `budget_ledger:read` |
| POST | `/ledgers/:id/recompute` | `budget_ledger:write` |
| GET | `/ledgers/:id/versions/:versionId/export?format=csv\|pdf` | `budget_ledger:read` |
| GET | `/ledgers/:id/trail` | `budget_ledger:read` |
| GET | `/jobs/:jobId/estimates` | `budget_ledger:read` |
| GET | `/ledgers/:id/measurements` | `budget_ledger:read` |

## Honest limits

- Actuals come from stored job-cost entries only; there is no
  automatic GL or invoice pull-in.
- Customer approval is recorded by staff from the customer's typed
  name (the existing attestation pattern); there is no public
  customer signing link yet.
- Ledger change orders are signed in the existing change-order flow
  (Project Management → Change Orders); the ledger does not duplicate
  that machinery.
- Not live until the Vercel deploy runs migration 0148. DB paths are
  unit-tested plus CI integration tests (`productLedger.int.test.ts`).
