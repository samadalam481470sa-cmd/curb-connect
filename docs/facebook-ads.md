# Facebook Ads section

The Ads section (Sales → Selling → Ads) connects Field Pro to Meta Business
Manager advertising. It is built gated and honest, following the
QuickBooks / payments-rail pattern: the Meta connector is **not connected**
today, and every screen says exactly what is missing instead of showing
invented figures.

## What the owner must do to connect (owner-only steps)

1. Link a Facebook account in Meta Accounts Center.
2. Approve the Meta Business Manager professional consent.
3. Name the Meta ad account in the Ads section (the account needs a payment
   method in Meta).

Each step is recorded in Field Pro (`ad_connections`, one row per org) from
the Connection card. No Meta token is stored in Field Pro — none reaches
this system. Live campaign reads additionally need `META_ADS_ACCESS_TOKEN`
on the API service and the live read verified against the connected
account; until then the performance view shows the honest empty state.

## What works today (no Meta connection needed)

- **Connection status** — `GET /v1/ads/status` names the missing steps.
  Step recording and ad-account naming are owner/admin (`ads:manage`).
- **Suggestions** — `GET /v1/ads/suggestions` grounds four suggestions in
  stored Field Pro data only:
  - *Storm response*: recent stored NOAA MRMS hail swaths (radar estimates,
    labeled as such) and whether a paused storm draft already covers them.
  - *Lead-source mix*: sales-lead counts per source (last 90 days). Cost
    per lead is never claimed — there is no spend data to divide by.
  - *Permit pipeline*: tracked permit-funnel leads by stage. Permit leads
    are fetched live and are not stored with ZIP codes, so ZIP targeting
    cannot be grounded in permit data — the suggestion says so.
  - *Meta Opportunity Score*: `insufficient_data` until Meta is connected
    and the live read is verified.
  Every suggestion cites its evidence or says `insufficient_data`.
  `POST /v1/ads/suggestions/explain` phrases one suggestion's grounded
  facts with the connected AI model (home Qwen server / open-model key);
  with no AI connected it answers an honest 503. The model never supplies
  numbers.
- **Campaign drafts** — local records (`ad_campaign_drafts`), PAUSED by
  design. Budgets are contractor-entered minor units; blank means not set.
  "Create in Meta (paused)" and "Approve activation" answer with the honest
  gated state until Meta is connected; activation approval is recorded
  with the stated daily budget and an audit entry, and nothing spends.
- **Lead intake** — `POST /v1/ads/leads/intake` records a lead into sales
  leads under a per-org "Facebook Ads" source (created on first use),
  idempotent on the Meta leadgen id (`inboundEventId`), with the usual
  duplicate flagging, activity row, `sales.lead_created` outbox task (so
  follow-ups pick it up), and audit entry. Consent is recorded as
  not_recorded — never assumed.

## Money rules (hard lines)

- Ad spend is real money: reads first, drafts paused by default.
- Activation and budget changes need explicit owner approval per action,
  with the daily budget stated in plain words first.
- No recurring or automated budget/status changes — ever. Scheduled work
  may only read and report.
- Metrics are reported only as Meta returns them, with the period named.
  No billing data (balance owed, payments, credits) exists in Meta tooling,
  so none is shown or derived.

## Permissions

- `ads:read` — owner, admin, salesperson, estimator, finance, read_only
- `ads:write` — owner, admin, salesperson, estimator, finance (drafts, lead intake)
- `ads:manage` — owner, admin (connection steps, create-in-Meta, activation)

## Data

Migration `0134_facebook_ads`: `ad_connections` (one row per org) and
`ad_campaign_drafts`, both tenant tables with RLS. Ad leads reuse the
existing enterprise `sales_leads` tables — no new lead storage.
