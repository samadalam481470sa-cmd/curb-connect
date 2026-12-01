-- 0141: drywall materials.
--   * drywall_estimates: material estimates from House Studio rooms
--     and/or plan-takeoff measurements. `inputs` holds every entered
--     assumption (wall height, sheet size, compound coverage, piece
--     length, waste, prices); NULL inside means "not entered" and the
--     API names it missing instead of assuming a value. `sources`
--     snapshots the rooms/measurements with ids so every quantity links
--     back. `results` holds computed lines; a line quantity is null
--     whenever an input it needs is missing. `supplier_order_id` is the
--     original PO; `invoice_id` is set once, on completion, to the
--     DRAFT invoice completion created (sending stays mailer-gated).
--   * drywall_receipts: entered on-site confirmations per material.
--     On-site inventory is the sum of these rows — nothing else.
--   * drywall_deliveries: planned deliveries, optionally anchored to a
--     stored schedule task. Conflicts are flagged, never auto-moved.
CREATE TABLE public.drywall_estimates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  job_id uuid NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','completed')),
  studio_house_id uuid,
  takeoff_project_id uuid,
  inputs jsonb NOT NULL,
  sources jsonb NOT NULL,
  results jsonb NOT NULL,
  missing_inputs jsonb NOT NULL DEFAULT '[]'::jsonb,
  supplier_order_id uuid,
  invoice_id uuid,
  completed_at timestamptz,
  completed_by_user_id uuid,
  currency char(3) NOT NULL DEFAULT 'USD',
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT drywall_estimates_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT drywall_estimates_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT drywall_estimates_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT drywall_estimates_studio_house_id_fk FOREIGN KEY (org_id, studio_house_id) REFERENCES public.studio_houses(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT drywall_estimates_takeoff_project_id_fk FOREIGN KEY (org_id, takeoff_project_id) REFERENCES public.plan_takeoff_projects(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT drywall_estimates_supplier_order_id_fk FOREIGN KEY (org_id, supplier_order_id) REFERENCES public.supplier_orders(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT drywall_estimates_invoice_id_fk FOREIGN KEY (org_id, invoice_id) REFERENCES public.invoices(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT drywall_estimates_completed_check CHECK (status <> 'completed' OR invoice_id IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX drywall_estimates_org_id_idx ON public.drywall_estimates(org_id);
--> statement-breakpoint
CREATE INDEX drywall_estimates_org_id_job_id_status_idx ON public.drywall_estimates(org_id, job_id, status);
--> statement-breakpoint
CREATE INDEX drywall_estimates_org_id_invoice_id_idx ON public.drywall_estimates(org_id, invoice_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.drywall_estimates');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.drywall_estimates TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.drywall_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  estimate_id uuid NOT NULL,
  job_id uuid NOT NULL,
  supplier_order_id uuid,
  material_key text NOT NULL CHECK (material_key IN ('board','compound','framing')),
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL CHECK (length(unit) BETWEEN 1 AND 40),
  received_on date NOT NULL,
  note text CHECK (note IS NULL OR length(note) <= 2000),
  entered_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT drywall_receipts_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT drywall_receipts_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT drywall_receipts_estimate_id_fk FOREIGN KEY (org_id, estimate_id) REFERENCES public.drywall_estimates(org_id, id) ON DELETE CASCADE,
  CONSTRAINT drywall_receipts_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT drywall_receipts_supplier_order_id_fk FOREIGN KEY (org_id, supplier_order_id) REFERENCES public.supplier_orders(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX drywall_receipts_org_id_idx ON public.drywall_receipts(org_id);
--> statement-breakpoint
CREATE INDEX drywall_receipts_org_id_estimate_id_material_key_idx ON public.drywall_receipts(org_id, estimate_id, material_key);
--> statement-breakpoint
CREATE INDEX drywall_receipts_org_id_job_id_idx ON public.drywall_receipts(org_id, job_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.drywall_receipts');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.drywall_receipts TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.drywall_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  estimate_id uuid NOT NULL,
  job_id uuid NOT NULL,
  schedule_task_id uuid,
  supplier_order_id uuid,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  planned_on date NOT NULL,
  materials jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','delivered','cancelled')),
  delivered_on date,
  note text CHECK (note IS NULL OR length(note) <= 2000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT drywall_deliveries_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT drywall_deliveries_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT drywall_deliveries_estimate_id_fk FOREIGN KEY (org_id, estimate_id) REFERENCES public.drywall_estimates(org_id, id) ON DELETE CASCADE,
  CONSTRAINT drywall_deliveries_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT drywall_deliveries_schedule_task_id_fk FOREIGN KEY (org_id, schedule_task_id) REFERENCES public.schedule_tasks(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT drywall_deliveries_supplier_order_id_fk FOREIGN KEY (org_id, supplier_order_id) REFERENCES public.supplier_orders(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX drywall_deliveries_org_id_idx ON public.drywall_deliveries(org_id);
--> statement-breakpoint
CREATE INDEX drywall_deliveries_org_id_estimate_id_planned_on_idx ON public.drywall_deliveries(org_id, estimate_id, planned_on);
--> statement-breakpoint
CREATE INDEX drywall_deliveries_org_id_job_id_status_idx ON public.drywall_deliveries(org_id, job_id, status);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.drywall_deliveries');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.drywall_deliveries TO fieldline_app, fieldline_platform;
