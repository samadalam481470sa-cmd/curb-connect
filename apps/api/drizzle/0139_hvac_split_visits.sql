-- 0139: HVAC split visits (phased work orders on schedule tasks).
--   * schedule_tasks gains contractor-defined visit labels: trade (e.g.
--     "hvac") + visit_type (e.g. "Rough-in", "Start-up") + visit_sequence
--     (phase order within the trade on the job). Existing tasks keep NULL
--     labels and behave exactly as before — no second task system.
--   * Readiness: readiness_status 'ready'/'not_ready'; a not-ready visit
--     always carries the crew's entered reason (CHECK below) plus who/when.
--   * Reschedule history: the dates before the last entered reschedule are
--     kept on the row so before/after stays visible. Dates are only ever
--     changed to values a person entered — nothing here guesses a date.
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS trade text CHECK (trade IS NULL OR length(trade) BETWEEN 1 AND 40);
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS visit_type text CHECK (visit_type IS NULL OR length(visit_type) BETWEEN 1 AND 60);
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS visit_sequence integer CHECK (visit_sequence IS NULL OR visit_sequence >= 1);
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS readiness_status text NOT NULL DEFAULT 'ready' CHECK (readiness_status IN ('ready','not_ready'));
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS not_ready_reason text CHECK (not_ready_reason IS NULL OR length(not_ready_reason) BETWEEN 1 AND 1000);
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS not_ready_at timestamptz;
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS not_ready_by_user_id uuid;
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS rescheduled_from_starts_on date;
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS rescheduled_from_ends_on date;
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD COLUMN IF NOT EXISTS rescheduled_at timestamptz;
--> statement-breakpoint
ALTER TABLE public.schedule_tasks ADD CONSTRAINT schedule_tasks_reason_required_when_not_ready_check CHECK (readiness_status <> 'not_ready' OR not_ready_reason IS NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS schedule_tasks_org_id_job_id_trade_visit_sequence_idx ON public.schedule_tasks(org_id, job_id, trade, visit_sequence);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS schedule_tasks_org_id_readiness_status_idx ON public.schedule_tasks(org_id, readiness_status);
