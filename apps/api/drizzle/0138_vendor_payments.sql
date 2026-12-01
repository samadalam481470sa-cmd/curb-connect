-- 0138: vendor payments.
--   * vendor_invoice_intakes + vendor_invoice_intake_rows: spreadsheet
--     invoice intake. Preview is stateless (nothing stored); confirm stores
--     the run and every row with its errors/warnings so exceptions stay
--     auditable. Valid rows create AP invoices (new source 'vendor_intake')
--     linked back here; invalid/duplicate/unmatched rows are stored as
--     skipped with plain reasons. Nothing is auto-approved. NULL
--     amount_minor on a row means the entered amount could not be parsed —
--     it displays as missing, never $0.
--   * vendor_payment_batches + vendor_payment_batch_items: approved AP
--     invoices grouped into a pay run with totals from stored amounts only,
--     per-vendor statements, and a remittance reference per item written
--     when the batch payment is recorded. recorded_via stays
--     'recorded_by_hand' until a regulated payments provider is connected
--     and actually moves money — 'recorded' and 'paid via provider' stay
--     distinct, and no fake paid state exists.
ALTER TABLE public.ap_invoices DROP CONSTRAINT IF EXISTS ap_invoices_source_check;
--> statement-breakpoint
ALTER TABLE public.ap_invoices ADD CONSTRAINT ap_invoices_source_check CHECK (source IN ('manual','invoice_intel','network_bill','vendor_intake'));
--> statement-breakpoint
CREATE TABLE public.vendor_invoice_intakes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  file_name text CHECK (file_name IS NULL OR length(file_name) <= 200),
  row_count integer NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  created_count integer NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  skipped_count integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  created_by_user_id uuid,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vendor_invoice_intakes_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT vendor_invoice_intakes_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX vendor_invoice_intakes_org_id_idx ON public.vendor_invoice_intakes(org_id);
--> statement-breakpoint
CREATE INDEX vendor_invoice_intakes_org_id_created_at_idx ON public.vendor_invoice_intakes(org_id, created_at);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.vendor_invoice_intakes');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vendor_invoice_intakes TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.vendor_invoice_intake_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  intake_id uuid NOT NULL,
  line_number integer NOT NULL CHECK (line_number >= 2),
  vendor_name text CHECK (vendor_name IS NULL OR length(vendor_name) <= 200),
  invoice_number text CHECK (invoice_number IS NULL OR length(invoice_number) <= 120),
  po_reference text CHECK (po_reference IS NULL OR length(po_reference) <= 120),
  job_number text CHECK (job_number IS NULL OR length(job_number) <= 80),
  cost_code text CHECK (cost_code IS NULL OR length(cost_code) <= 60),
  amount_minor bigint,
  currency char(3) NOT NULL DEFAULT 'USD',
  due_on text,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  supplier_order_id uuid,
  job_id uuid,
  ap_invoice_id uuid,
  disposition text NOT NULL DEFAULT 'skipped' CHECK (disposition IN ('created','skipped')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vendor_invoice_intake_rows_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT vendor_invoice_intake_rows_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT vendor_invoice_intake_rows_intake_id_fk FOREIGN KEY (org_id, intake_id) REFERENCES public.vendor_invoice_intakes(org_id, id) ON DELETE CASCADE,
  CONSTRAINT vendor_invoice_intake_rows_supplier_order_id_fk FOREIGN KEY (org_id, supplier_order_id) REFERENCES public.supplier_orders(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_invoice_intake_rows_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_invoice_intake_rows_ap_invoice_id_fk FOREIGN KEY (org_id, ap_invoice_id) REFERENCES public.ap_invoices(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX vendor_invoice_intake_rows_org_id_idx ON public.vendor_invoice_intake_rows(org_id);
--> statement-breakpoint
CREATE INDEX vendor_invoice_intake_rows_org_id_intake_id_line_number_idx ON public.vendor_invoice_intake_rows(org_id, intake_id, line_number);
--> statement-breakpoint
CREATE INDEX vendor_invoice_intake_rows_org_id_ap_invoice_id_idx ON public.vendor_invoice_intake_rows(org_id, ap_invoice_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.vendor_invoice_intake_rows');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vendor_invoice_intake_rows TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.vendor_payment_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','recorded','cancelled')),
  pay_on date,
  currency char(3) NOT NULL DEFAULT 'USD',
  total_minor bigint NOT NULL DEFAULT 0,
  item_count integer NOT NULL DEFAULT 0 CHECK (item_count >= 0),
  note text CHECK (note IS NULL OR length(note) <= 2000),
  approved_by_user_id uuid,
  approved_at timestamptz,
  recorded_by_user_id uuid,
  recorded_at timestamptz,
  recorded_via text CHECK (recorded_via IS NULL OR recorded_via IN ('recorded_by_hand','provider')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vendor_payment_batches_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT vendor_payment_batches_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX vendor_payment_batches_org_id_idx ON public.vendor_payment_batches(org_id);
--> statement-breakpoint
CREATE INDEX vendor_payment_batches_org_id_status_idx ON public.vendor_payment_batches(org_id, status);
--> statement-breakpoint
CREATE INDEX vendor_payment_batches_org_id_pay_on_idx ON public.vendor_payment_batches(org_id, pay_on);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.vendor_payment_batches');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vendor_payment_batches TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.vendor_payment_batch_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  ap_invoice_id uuid NOT NULL,
  amount_minor bigint NOT NULL,
  vendor_name text NOT NULL CHECK (length(vendor_name) BETWEEN 1 AND 200),
  invoice_number text CHECK (invoice_number IS NULL OR length(invoice_number) <= 120),
  remittance_reference text CHECK (remittance_reference IS NULL OR length(remittance_reference) <= 120),
  remittance_note text CHECK (remittance_note IS NULL OR length(remittance_note) <= 2000),
  recorded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vendor_payment_batch_items_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT vendor_payment_batch_items_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT vendor_payment_batch_items_batch_id_fk FOREIGN KEY (org_id, batch_id) REFERENCES public.vendor_payment_batches(org_id, id) ON DELETE CASCADE,
  CONSTRAINT vendor_payment_batch_items_ap_invoice_id_fk FOREIGN KEY (org_id, ap_invoice_id) REFERENCES public.ap_invoices(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_payment_batch_items_org_id_batch_id_ap_invoice_id_uq UNIQUE (org_id, batch_id, ap_invoice_id)
);
--> statement-breakpoint
CREATE INDEX vendor_payment_batch_items_org_id_idx ON public.vendor_payment_batch_items(org_id);
--> statement-breakpoint
CREATE INDEX vendor_payment_batch_items_org_id_ap_invoice_id_idx ON public.vendor_payment_batch_items(org_id, ap_invoice_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.vendor_payment_batch_items');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.vendor_payment_batch_items TO fieldline_app, fieldline_platform;
