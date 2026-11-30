# Full wiring audit — 2026-11-30

Base: origin/main `8e96515` (Facebook Ads section, migration 0135). Owner directive:
"make sure every functional part and button feature works." Additive only; nothing removed.

## 1. Web→API wiring — clean

- 511 distinct web API paths extracted from `apps/web/src` (endpoints.ts + feature code)
  matched against 701 API route patterns (697 normalized) across `apps/api/src`.
- Zero unmatched calls. 24 apparent misses were template-literal artifacts
  (`${...}` query strings, dynamic action segments); every base route verified present,
  including `const path` registrations.
- Spot-verified: `/assignments`, `/bidding/offers/:id/decision`,
  `/enterprise/rfis/:id/status`, `/enterprise/takeoff/plan-sets/:planId/sheets/:sheetId/context`,
  `/job-cost/milestone-payments` (GET/POST/PATCH), `/portal/document` (+`/click`, `/sign`),
  `/home/projects/:id/export.ifc`, `/enterprise/blueprint/control-evidence/:id/download`.

## 2. Dead UI — none found

- No `href="#"`, no empty `href`, no empty `onClick` handlers.
- Every `<button>` has a handler or submit type (19 initial regex hits were `>=`
  inside `disabled={...}` expressions; verified by reading the JSX).
- 9 `<form>` elements without `onSubmit` are GET search forms (`action` + `method="get"`)
  — functional.
- 127 internal links checked; the 2 apparent misses are real API download routes.
- Two honest "not available yet" states remain and are correct, not dead ends:
  `SearchView.tsx` (search) and `NotificationsView.tsx` (notification preferences).

## 3. Module registration — clean

- 78 module dirs = 78 registry entries in `apps/api/src/modules/registry.ts`.
- `app.test.ts` expects 78 — consistent.
- 194 RBAC actions defined; 112 used; zero used-but-undefined actions.

## 4. Connections — all verified data-carrying

- Feasibility→community: `landFeasibility/index.ts` stamps `communityId`, idempotent.
- House→job Start build: `POST /land-management/houses/:id/start-build` (landManagement:1098).
- Plan→estimate record + proposal accept→budget: `proposals/index.ts` inserts `jobCostBudgets` (line 864).
- Assignment→mirrored job: unique `(org_id, assignment_key)` idempotency in assignments service.
- Portal contract resolution: `pickPortalContractId(house.contractId, direct)` in portal module.
- Invoice send/email: `POST /invoices/:id/send` + outbox worker `emailInvoice` (tasks.ts:423,
  handler registered at tasks.ts:1218); delivery gated on mailer, honest states.
- Engagement view links: `/portal/document`, `/portal/document/click`, `/portal/document/sign`
  registered (engagement/index.ts:715/760/789); Billing "Customer viewed" column renders
  "Opened <date/time>" / "Not opened yet".
- Ads: `/ads` route (routes.ts:801, navOrder 85), status/performance/suggestions/drafts/leads
  endpoints wired in AdsView; lead intake source `FACEBOOK_ADS_SOURCE_NAME = 'Facebook Ads'`
  (ads/index.ts:56) feeding salesLeads + `sales.lead_created` follow-ups.
- Job Cost milestone payments: web queries/mutations match API routes; null amounts render
  "Insufficient data" (JobCostView.tsx:493/519/523).

## 5. Backend — clean

- Migration journal: 136 entries through `0135_facebook_ads`, sequential idx, no dup tags,
  every tag has its SQL file. One orphan SQL file `0049_supplypro_gm` — settled, covered by
  journaled `0051_reconcile_supplypro_gm`; do not add a duplicate entry.
- No `console.log` in production source (3 hits are us-buildings CLI scripts, not shipped code).
- No TODO/FIXME markers in api/web source.
- 171 honest gated-state references (`not_connected`, `dependency_unavailable`, etc.) intact —
  nothing fake-live. Gated list: mailer/email delivery (parked last by owner), Stripe keys,
  Meta Ads link + consent (FACEBOOK_ACCOUNT_LINK_REQUIRED), HOME_AI_BASE_URL / open-model key,
  Twilio/telephony + voice webhook signature verification, WEB_PUSH_VAPID keys, QuickBooks,
  payments rail provider, SerpApi, Play/Apple accounts, Renditions per-portal adapters.

## 6. UI/UX

- 86 route definitions, no duplicate paths; 140 pages (enterprise sub-pages and public/legal
  pages intentionally have no primary-nav route definition; dynamic detail routes like
  `/curb/projects/:id` are served by their section page components).
- Newest views sampled: `/ads` (loading + error + honest empty states), `/view` +
  DocumentView (expired-link message, error hints, sign error state), Billing viewed column,
  Job Cost milestones (loading/error/empty + "Insufficient data"). All present.

## Bugs fixed

None required — this pass found no real wiring bugs, dead UI, or broken connections.
No code changes were made; this audit record is the only file added.

## Checks (tree at 8e96515)

- Lint: clean, exit 0 (`--max-warnings=0`).
- Typecheck: 0 errors across all workspaces.
- Unit suite, exit 0: API 1,053 passed / 1 skipped (128 files); web 583/583 (99);
  contracts 161/161; ui 89/89; pdf 28/28; geometry 45/45; pricing 35/35;
  us-buildings 43/43; building-schema 43 + 1 skipped; dev-idp 7/7; plus 122/122 (13 files).
  No known-flake failures this run.
- Login separately: API oidc-email + accountDeletion 7/7; web SignUpView 4/4 → 11/11.

## Honest limits

- No real-browser visual pass (standing limitation) — verified by code, tests, and
  route matching, not by screenshots.
- DB-backed paths proven by unit tests only (no local Postgres; CI/Render to prove).
- Code on main is not live until a Render api-first deploy runs migrations through 0135.
