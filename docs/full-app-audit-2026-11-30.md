# Full-app audit — 2026-11-30

Tree audited: HEAD ed96f63 (origin/main) plus the uncommitted plan-import changes
(22 files, no migration), then rebased onto a478716 (ready-mix dispatch +
telematics + concrete quality, migrations 0122–0124) and re-audited. Owner
directive: everything works, everything connects, usable, bugs and UI/UX
issues found and fixed, backend engineered to work, BuilderGM-grade. Additive
only; gated features stay gated.

## Wiring audit

- Every web API call matches a registered API route. 439 distinct web paths
  checked against 504 API route patterns; the only apparent misses were
  `const path = ...; app.get(path, ...)` registrations (enterprise, portal,
  roof-storms), verified present by direct grep.
- Every API module directory is registered (`apps/api/src/modules/registry.ts`);
  zero unregistered module dirs. `app.test.ts` module-count assertion passes.
- No dead buttons: no `href="#"`, no empty `onClick` handlers in `apps/web/src`.
- The two "not available yet" strings are honest gated states, not dead ends:
  `apps/web/src/features/search/SearchView.tsx:66` (search index empty state)
  and `apps/web/src/features/settings/NotificationsView.tsx:99` (notification
  service not enabled in the environment). Both render only on a `not_found`
  API response; the working UI renders otherwise.
- Plan-import UI is wired: `PlanImportSection` imported and rendered in
  `apps/web/src/features/planToBid/PlanTakeoffPanel.tsx` (lines 32, 977).

## Connection audit (BuilderGM standard)

Verified data-carrying links (code + existing tests):

- Feasibility → community: `landFeasibility/index.ts` converts a saved project
  into community + phases + lots and stamps `communityId` (idempotent).
- House → job "Start build": `POST /land-management/houses/:id/start-build`
  (`landManagement/index.ts:1098`) creates the job, links `land_houses.job_id`,
  seeds budget + schedule.
- Plan → estimate record: `estimates.studio_house_id`; proposal accept seeds
  `jobCostBudgets` (`proposals/index.ts:762`).
- Assign whole house/phase: `work_assignments` with payload snapshot; mirrored
  job in assignee org linked by unique `jobs.assignment_key`
  (`db/schema/jobs.ts:69,88`).
- Homeowner portal house link: contract resolved via `land_houses.contract_id`
  (`portal/homeLink.ts`, `portal/index.ts:143`).
- Permit funnel: Irving explicitly skipped as historical
  (`permitLeads/search.ts:152`).
- Dispatch/telematics/quality: on main as a478716 (migrations 0122–0124);
  scheduler gating on mixer DVIR present in that build.

## Backend audit

- `npm run lint` — clean, exit 0.
- `npm run typecheck` — 0 errors, exit 0.
- `npm run test:unit` on ed96f63 tree — per-workspace: API 959 passed /
  1 skipped / 1 failed (the known chunked-upload load-timeout flake,
  verified 10/10 alone); web 574/574; contracts 161/161; ui 89/89; pdf
  28/28; geometry 45/45; pricing 35/35; us-buildings 43/43;
  building-schema 43/43 (1 skipped file); dev-idp 7/7.
- `npm run test:unit` on merged a478716 tree — API 1002 passed / 1 skipped;
  web 574/574; contracts 160 passed / 1 failed (the rbac route-registry
  list, fixed below and re-verified 11/11); ui 89/89; pdf 28/28; geometry
  45/45; pricing 35/35; us-buildings 43/43; building-schema 43/43;
  dev-idp 7/7. Lint clean, typecheck 0 errors on the merged tree.
- Login separately (both trees): API oidc-email + accountDeletion 7/7;
  web SignUpView 4/4.
- Migration journal: 122 entries, idx 0–121 sequential, no duplicate tags,
  every journal entry has its SQL file. One SQL file without a journal entry:
  `0049_supplypro_gm.sql`, covered by journaled `0051_reconcile_supplypro_gm`
  (pre-existing, reconciled; no action needed).
- Gated honesty: 117 `not_connected` / `dependency_unavailable` / "not
  connected" states in the API; email, Stripe, telephony, push, QuickBooks,
  payments rail remain gated until the owner connects accounts. Nothing
  fake-live found.
- No `console.log` in production source.

## UI/UX audit

- 132 App Router pages; duplicate-URL guard test (`app/routes.test.ts`) and
  navigation test pass (18/18 with SignUpView).
- Viewport metadata present (`app/layout.tsx:33`); nested NavTree with
  persisted expand state, mobile bottom bar, `/field` mobile screens.
- Empty/loading/error states present in sampled views (Search, Notifications,
  Plan Takeoff) using shared `EmptyState`/`Skeleton`/`ErrorNotice`.
- No real-browser visual pass was run in this audit (same limitation as prior
  builds); visual verification remains an owner-side step.

## Dispatch sections (a478716)

- Pages present: `/dispatch-pilot`, `/truck-telematics`, `/concrete-quality`
  under `apps/web/src/app/(app)/`, each rendering its feature view behind a
  `RouteGate` (`dispatchPilot`, `concreteQuality`).
- API modules `concrete` + `telematics` registered in
  `apps/api/src/modules/registry.ts` (lines 423–432) with honest summaries
  (no GPS faked; telematics gated until hardware reports).
- Routes defined in the contracts registry (`packages/contracts/src/routes.ts:761`)
  and expected by the web navigation test.
- Journal after rebase: 125 entries, idx 0–124 sequential, no duplicates,
  every entry has its SQL file; `0049_supplypro_gm.sql` remains the one
  journal-less file, covered by journaled `0051_reconcile_supplypro_gm`
  (settled; no duplicate entry added).

## Invoice email path (owner addition)

Full path verified wired end to end:

- Create: recipient email field in `BillingView.tsx` (line 296, validated
  with `MailAddressSchema` at line 380, remembered per partner company).
- Send: `POST /invoices/:invoiceId/send` (`invoices/index.ts:944`) issues the
  invoice, delivers it in-app, and queues the email copy through the
  transactional outbox (`invoice.email` task, attempt-numbered idempotency
  key, max 6 attempts). `POST /invoices/:invoiceId/email` (line 969)
  re-emails.
- Worker: `emailInvoice` (`jobs/tasks.ts:405`) builds the email + PDF and
  sends via the mailer client from the sender's connected mailbox. Outcomes
  are recorded honestly: `sent` only on mailer success; `failed` with a
  plain reason (e.g. "Connect Gmail or Outlook in Settings > Email, then
  email the invoice again") when the mailer is not connected; `unknown`
  when delivery may have happened (never auto-resent).
- UI: the Email column (`InvoiceEmailCell`, `BillingView.tsx:527`) shows the
  recipient, a status pill, the from address when sent, and the error text
  when failed. Toasts say "is being emailed" (queued), never a fake "sent".
- What works now: invoice creation, in-app delivery, email queueing, status
  and error display, re-email action. What unlocks when the mailer connects
  (owner's Google/Microsoft app steps, parked for last): actual delivery to
  the recipient's inbox. Until then every attempt ends in the honest
  not-connected error with the invoice saved and ready to re-send.

## Fixes applied in this pass

1. `packages/contracts/src/rbac.test.ts` — the dispatch push (a478716) added
   three primary routes (Dispatch Pilot, Truck Telematics, Concrete Quality)
   but the route-registry test's expected label list was not updated, so the
   test failed on main. Added the three labels (additive, test-only). Test
   now passes 11/11.

No other confirmed bug, broken link, or dead end was found that wasn't
already an honest gated state. Plan-import changes were preserved untouched
through the rebase (only overlap was `packages/contracts/src/index.ts`,
auto-merged).

## Flagged for the owner (unchanged, pre-existing)

- `marketing-preview/index.html` still carries old one-time-fee claims;
  buy buttons still POST to `/api/checkout`.
- RoofRecordPanel keeps a stale in-memory `saved.versionNumber` after a
  server confirm until the user presses Load (message tells them to).
- Voice front desk still needs webhook signature verification + provider
  wiring before public exposure.
- Render migration proof (0110–0124) still needs api logs or a signed-in
  check; needs the owner's Google sign-in to restart the dashboard check.
- Owner-gated connections still pending: mailer (parked last), Stripe,
  SerpApi, Qwen/home AI, Twilio/telephony, VAPID keys, Play Console,
  Apple Developer, DMCA agent registration.
