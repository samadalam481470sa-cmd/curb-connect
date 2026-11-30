CREATE TABLE enterprise_suite.estimate_assembly_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  assembly_id uuid NOT NULL,
  previous_revision_id uuid,
  revision_number integer NOT NULL CHECK (revision_number > 0),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 180),
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  driver_unit text NOT NULL,
  components jsonb NOT NULL CHECK (jsonb_typeof(components) = 'array'),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 1000),
  published_by_user_id uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, assembly_id, id),
  UNIQUE (org_id, assembly_id, revision_number),
  UNIQUE (org_id, client_request_id),
  CHECK ((revision_number = 1) = (previous_revision_id IS NULL)),
  FOREIGN KEY (org_id, assembly_id, previous_revision_id)
    REFERENCES enterprise_suite.estimate_assembly_revisions(org_id, assembly_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX enterprise_estimate_assembly_choices_idx ON enterprise_suite.estimate_assembly_revisions
  (org_id, currency, assembly_id, revision_number DESC);
--> statement-breakpoint
CREATE TABLE enterprise_suite.project_estimate_assembly_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  estimate_revision_id uuid NOT NULL,
  assembly_revision_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, estimate_revision_id, client_request_id),
  FOREIGN KEY (org_id, project_id, estimate_revision_id)
    REFERENCES enterprise_suite.project_estimate_revisions(org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, assembly_revision_id)
    REFERENCES enterprise_suite.estimate_assembly_revisions(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
ALTER TABLE enterprise_suite.project_estimate_lines
  ADD COLUMN assembly_source jsonb,
  DROP CONSTRAINT project_estimate_lines_unit_check,
  ADD CONSTRAINT project_estimate_lines_unit_check CHECK (
    unit IN ('ft', 'in', 'yd', 'm', 'cm', 'mm', 'sq_ft', 'sq_in', 'sq_yd', 'sq_m', 'sq_cm', 'sq_mm', 'ea', 'hr', 'day')
  );
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.estimate_assembly_revisions'::regclass);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.project_estimate_assembly_applications'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.estimate_assembly_revisions,
  enterprise_suite.project_estimate_assembly_applications TO fieldline_app, fieldline_platform;
