-- 0148: Product Ledger — versioned job budgets with dual-party lock.
--   * budget_ledgers: one ledger per job, optionally tied to a stored
--     estimate (and the revision it was seeded from) and/or a
--     plan-takeoff project. `baseline_version_id` is the first approved
--     version; its composite tenant FK is added after budget_versions
--     exists (the two tables reference each other).
--   * budget_versions: one worksheet version. Draft versions are
--     editable while the ledger is open; dual-party approval freezes a
--     version. A change order creates a new version; approved versions
--     are never edited, only superseded.
--   * budget_lines: the lines of one version, grouped by entered
--     division/trade, with takeoff quantities linked from stored
--     measurements. Amounts are quantity × entered unit price or an
--     entered lump sum; NULL means "not entered" (shown as missing,
--     never $0).
--   * budget_approvals: builder + customer approval records with the
--     SHA-256 of the exact version content approved.
CREATE TABLE public.budget_ledgers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  job_id uuid NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','locked')),
  currency char(3) NOT NULL DEFAULT 'USD',
  estimate_id uuid,
  estimate_revision_id uuid,
  takeoff_project_id uuid,
  baseline_version_id uuid,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budget_ledgers_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT budget_ledgers_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT budget_ledgers_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT budget_ledgers_estimate_id_fk FOREIGN KEY (org_id, estimate_id) REFERENCES public.estimates(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT budget_ledgers_estimate_revision_id_fk FOREIGN KEY (org_id, estimate_revision_id) REFERENCES public.estimate_revisions(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT budget_ledgers_takeoff_project_id_fk FOREIGN KEY (org_id, takeoff_project_id) REFERENCES public.plan_takeoff_projects(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX budget_ledgers_org_id_idx ON public.budget_ledgers(org_id);
--> statement-breakpoint
CREATE INDEX budget_ledgers_org_id_job_id_idx ON public.budget_ledgers(org_id, job_id);
--> statement-breakpoint
CREATE INDEX budget_ledgers_org_id_estimate_id_idx ON public.budget_ledgers(org_id, estimate_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.budget_ledgers');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.budget_ledgers TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.budget_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  ledger_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','superseded')),
  change_order_id uuid,
  total_minor bigint CHECK (total_minor IS NULL OR total_minor >= 0),
  unpriced_line_count integer NOT NULL DEFAULT 0 CHECK (unpriced_line_count >= 0),
  note text CHECK (note IS NULL OR length(note) <= 2000),
  created_by_user_id uuid,
  frozen_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budget_versions_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT budget_versions_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT budget_versions_ledger_id_fk FOREIGN KEY (org_id, ledger_id) REFERENCES public.budget_ledgers(org_id, id) ON DELETE CASCADE,
  CONSTRAINT budget_versions_change_order_id_fk FOREIGN KEY (org_id, change_order_id) REFERENCES public.change_orders(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT budget_versions_org_id_ledger_id_version_number_uq UNIQUE (org_id, ledger_id, version_number)
);
--> statement-breakpoint
CREATE INDEX budget_versions_org_id_idx ON public.budget_versions(org_id);
--> statement-breakpoint
CREATE INDEX budget_versions_org_id_ledger_id_status_idx ON public.budget_versions(org_id, ledger_id, status);
--> statement-breakpoint
CREATE INDEX budget_versions_org_id_change_order_id_idx ON public.budget_versions(org_id, change_order_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.budget_versions');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.budget_versions TO fieldline_app, fieldline_platform;
--> statement-breakpoint
ALTER TABLE public.budget_ledgers
  ADD CONSTRAINT budget_ledgers_baseline_version_id_fk
  FOREIGN KEY (org_id, baseline_version_id) REFERENCES public.budget_versions(org_id, id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE TABLE public.budget_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  ledger_id uuid NOT NULL,
  version_id uuid NOT NULL,
  cost_code text NOT NULL CHECK (length(cost_code) BETWEEN 1 AND 24),
  division text CHECK (division IS NULL OR length(division) <= 120),
  trade text CHECK (trade IS NULL OR length(trade) <= 80),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 300),
  kind text NOT NULL DEFAULT 'work' CHECK (kind IN ('work','allowance')),
  quantity numeric(18,6) CHECK (quantity IS NULL OR quantity >= 0),
  unit text CHECK (unit IS NULL OR length(unit) <= 40),
  unit_price_minor bigint CHECK (unit_price_minor IS NULL OR unit_price_minor >= 0),
  amount_minor bigint CHECK (amount_minor IS NULL OR amount_minor >= 0),
  source_type text NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual','estimate','takeoff','job_cost','change_order')),
  source_id uuid,
  source_label text CHECK (source_label IS NULL OR length(source_label) <= 300),
  confidence text NOT NULL DEFAULT 'missing' CHECK (confidence IN ('entered','estimate','takeoff','missing')),
  sort_order integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budget_lines_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT budget_lines_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT budget_lines_ledger_id_fk FOREIGN KEY (org_id, ledger_id) REFERENCES public.budget_ledgers(org_id, id) ON DELETE CASCADE,
  CONSTRAINT budget_lines_version_id_fk FOREIGN KEY (org_id, version_id) REFERENCES public.budget_versions(org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX budget_lines_org_id_idx ON public.budget_lines(org_id);
--> statement-breakpoint
CREATE INDEX budget_lines_org_id_version_id_sort_order_idx ON public.budget_lines(org_id, version_id, sort_order);
--> statement-breakpoint
CREATE INDEX budget_lines_org_id_ledger_id_cost_code_idx ON public.budget_lines(org_id, ledger_id, cost_code);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.budget_lines');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.budget_lines TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.budget_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  ledger_id uuid NOT NULL,
  version_id uuid NOT NULL,
  party text NOT NULL CHECK (party IN ('builder','customer')),
  signer_name text NOT NULL CHECK (length(signer_name) BETWEEN 2 AND 200),
  document_sha256 text NOT NULL CHECK (length(document_sha256) = 64),
  method text NOT NULL DEFAULT 'typed_name_attestation',
  recorded_by_user_id uuid,
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT budget_approvals_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT budget_approvals_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT budget_approvals_ledger_id_fk FOREIGN KEY (org_id, ledger_id) REFERENCES public.budget_ledgers(org_id, id) ON DELETE CASCADE,
  CONSTRAINT budget_approvals_version_id_fk FOREIGN KEY (org_id, version_id) REFERENCES public.budget_versions(org_id, id) ON DELETE CASCADE,
  CONSTRAINT budget_approvals_org_id_version_id_party_uq UNIQUE (org_id, version_id, party)
);
--> statement-breakpoint
CREATE INDEX budget_approvals_org_id_idx ON public.budget_approvals(org_id);
--> statement-breakpoint
CREATE INDEX budget_approvals_org_id_ledger_id_idx ON public.budget_approvals(org_id, ledger_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.budget_approvals');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.budget_approvals TO fieldline_app, fieldline_platform;
