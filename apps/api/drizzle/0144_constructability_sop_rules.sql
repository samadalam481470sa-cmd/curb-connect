-- 0142: Schedule Quality Report SOP rules (constructability check).
--   * schedule_sop_rules: contractor-entered sequence rules read as
--     "before work must finish before after work starts" plus an
--     entered gap in days. Each side matches schedule tasks by
--     entered labels only (trade, visit type, title text). The
--     Schedule Quality Report itself is computed read-only from
--     stored tasks, dependency links and RFIs — running it stores
--     nothing and changes no dates, logic, status, or RFI state.
CREATE TABLE public.schedule_sop_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  before_side jsonb NOT NULL CHECK (jsonb_typeof(before_side) = 'object'),
  after_side jsonb NOT NULL CHECK (jsonb_typeof(after_side) = 'object'),
  min_gap_days integer NOT NULL DEFAULT 0 CHECK (min_gap_days BETWEEN 0 AND 3650),
  active boolean NOT NULL DEFAULT true,
  note text CHECK (note IS NULL OR length(note) <= 2000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT schedule_sop_rules_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT schedule_sop_rules_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX schedule_sop_rules_org_id_idx ON public.schedule_sop_rules(org_id);
--> statement-breakpoint
CREATE INDEX schedule_sop_rules_org_id_active_idx ON public.schedule_sop_rules(org_id, active);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.schedule_sop_rules');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.schedule_sop_rules TO fieldline_app, fieldline_platform;
