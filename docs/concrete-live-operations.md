# Concrete live operations

Live operations adds one read-focused board over the records Field Pro
already stores: dispatch orders and load tickets, truck telematics device
reports, load stage events, and quality measurements. It is built in Field
Pro's own code and wording. No third-party product code, text, branding, or
patented measurement method is used.

## What it shows

- **Operations board** (`GET /v1/concrete/live-ops/board?date=`): every
  fleet truck with its latest device-reported position (blank when no device
  reported one — positions are never guessed), today's sites with geofence
  pins when a jobsite zone is linked to the job, and loads with status,
  ticket, and an ETA only when stored data supports one. ETA basis is always
  named: dispatcher-entered text, requested arrival time, or batch time plus
  entered travel minutes.
- **Attention panel** (`GET /v1/concrete/live-ops/attention?from=&to=`):
  flags derived from stored records — water added (load water log or quality
  measurement), returned concrete (entered yards returned), long waits
  (arrival/wait to pour stage events over 30 minutes), out-of-tolerance
  batches (entered mix spec ranges), and loads past their entered discharge
  limit. Each flag cites its source. Flags stay visible until the signed-in
  user marks them read (`POST /v1/concrete/live-ops/attention/read`); read
  state is stored per user in `concrete_attention_reads` (migration 0140).
- **Back at plant** (`GET /v1/concrete/live-ops/back-at-plant`): trucks on
  active loads with an estimated return only when an entered empty-travel
  estimate and a batch/stage timestamp exist. The basis is named; rows
  without an estimate name the missing input.
- **Site and plant panels** (`GET /v1/concrete/live-ops/panels?date=`):
  ordered vs batched vs delivered vs returned yards, trucks on site, next
  arrival, and average cycle time from stage events — per order/site and
  rolled up per plant. Single-plant orgs see an honest single-plant state.
- **Peaks** (`GET /v1/concrete/live-ops/peaks?from=&to=`): wait, water,
  returns, and incident totals by plant and by site. Blank means no stored
  record supports the number.
- **Day replay** (`GET /v1/concrete/live-ops/replay?date=`): stored stage,
  telemetry, and quality events for the day in time order.

## Honest limits

- Slump and water values appear only from an entered test or a
  sensor-sourced measurement, labeled by source. There is no in-drum video
  or AI slump measurement; sensor values exist only when a connected device
  actually reports them through Truck Telematics ingestion.
- No GPS position is ever inferred from addresses, labels, or schedules.
- ETAs and plant-return estimates are arithmetic on stored, entered inputs
  and are labeled as such. They are not live tracking.
- Database-backed paths are covered by unit tests for the pure logic and by
  integration tests in CI; they prove out on the Vercel deploy that runs
  migration 0140.
