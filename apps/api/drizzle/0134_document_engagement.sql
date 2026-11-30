-- 0134: document engagement tracking + milestone payments.
-- Customer view links for invoices, proposals and estimates record opened / clicked /
-- signed engagement (typed-name attestation, same pattern as change orders). An open is
-- recorded only when the customer actually visits the link; email open pixels are blocked
-- by many mail clients, so nothing here claims an open that was not recorded. Only the
-- SHA-256 of a view-link token is stored as the lookup key; the token itself is sealed
-- with SESSION_SECRET so email workers can rebuild the link (same pattern as portal_tokens).
-- Milestone payments tie contractor-entered amounts/due dates to job schedule milestones;
-- null amount means not entered yet, never $0.
ALTER TYPE "public"."notification_category" ADD VALUE 'invoice_viewed' BEFORE 'invoice_approved';
--> statement-breakpoint
CREATE TABLE public.document_engagements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('invoice','proposal','estimate')),
  subject_id uuid NOT NULL,
  subject_version_id uuid,
  token_hash varchar(64) NOT NULL CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  sealed_token text,
  recipient_name text CHECK (recipient_name IS NULL OR length(recipient_name) <= 200),
  recipient_email text CHECK (recipient_email IS NULL OR length(recipient_email) <= 320),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_by_user_id uuid,
  notify_user_id uuid,
  first_opened_at timestamptz,
  last_opened_at timestamptz,
  open_count integer NOT NULL DEFAULT 0 CHECK (open_count >= 0),
  first_clicked_at timestamptz,
  last_clicked_at timestamptz,
  click_count integer NOT NULL DEFAULT 0 CHECK (click_count >= 0),
  signed_at timestamptz,
  signer_name text CHECK (signer_name IS NULL OR length(signer_name) <= 200),
  document_sha256 varchar(64) CHECK (document_sha256 IS NULL OR document_sha256 ~ '^[a-f0-9]{64}$'),
  envelope_id uuid,
  notified_first_open_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_engagements_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT document_engagements_token_hash_uq UNIQUE (token_hash),
  CONSTRAINT document_engagements_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT document_engagements_subject_version_id_fk FOREIGN KEY (org_id, subject_version_id) REFERENCES public.proposal_versions(org_id, id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK ((signed_at IS NULL) = (signer_name IS NULL))
);
--> statement-breakpoint
CREATE INDEX document_engagements_org_id_idx ON public.document_engagements(org_id);
--> statement-breakpoint
CREATE INDEX document_engagements_org_id_subject_type_subject_id_idx ON public.document_engagements(org_id, subject_type, subject_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.document_engagements');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.document_engagements TO fieldline_app, fieldline_platform;
--> statement-breakpoint
ALTER TABLE public.proposal_selections
  ADD COLUMN IF NOT EXISTS signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS signer_name text CHECK (signer_name IS NULL OR length(signer_name) <= 200),
  ADD COLUMN IF NOT EXISTS document_sha256 varchar(64) CHECK (document_sha256 IS NULL OR document_sha256 ~ '^[a-f0-9]{64}$');
--> statement-breakpoint
CREATE TABLE public.milestone_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  job_id uuid NOT NULL,
  schedule_task_id uuid,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  amount_minor bigint CHECK (amount_minor IS NULL OR amount_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'USD',
  due_on date,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','due','invoiced','paid','waived')),
  draw_request_id uuid,
  progress_application_id uuid,
  invoice_id uuid,
  paid_at timestamptz,
  note text CHECK (note IS NULL OR length(note) <= 1000),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT milestone_payments_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT milestone_payments_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT milestone_payments_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT milestone_payments_schedule_task_id_fk FOREIGN KEY (org_id, schedule_task_id) REFERENCES public.schedule_tasks(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT milestone_payments_draw_request_id_fk FOREIGN KEY (org_id, draw_request_id) REFERENCES public.draw_requests(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT milestone_payments_progress_application_id_fk FOREIGN KEY (org_id, progress_application_id) REFERENCES public.progress_billing_applications(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT milestone_payments_invoice_id_fk FOREIGN KEY (org_id, invoice_id) REFERENCES public.invoices(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX milestone_payments_org_id_idx ON public.milestone_payments(org_id);
--> statement-breakpoint
CREATE INDEX milestone_payments_org_id_job_id_sort_order_idx ON public.milestone_payments(org_id, job_id, sort_order);
--> statement-breakpoint
CREATE INDEX milestone_payments_org_id_job_id_status_idx ON public.milestone_payments(org_id, job_id, status);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.milestone_payments');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.milestone_payments TO fieldline_app, fieldline_platform;
