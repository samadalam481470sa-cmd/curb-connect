CREATE TABLE enterprise_suite.project_estimate_schedule_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  estimate_revision_id uuid NOT NULL,
  estimate_version integer NOT NULL CHECK (estimate_version > 0),
  template_revision_id uuid NOT NULL,
  template_name text NOT NULL,
  planned_start date NOT NULL,
  tasks jsonb NOT NULL CHECK (jsonb_typeof(tasks) = 'array'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  published_by_user_id uuid,
  published_at timestamptz,
  publication_reason text,
  publication_request_id uuid,
  publication_request_hash varchar(64),
  UNIQUE (org_id, project_id, id),
  UNIQUE (org_id, project_id, estimate_revision_id, client_request_id),
  FOREIGN KEY (org_id, project_id, estimate_revision_id)
    REFERENCES enterprise_suite.project_estimate_revisions(org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, template_revision_id)
    REFERENCES enterprise_suite.schedule_templates(org_id, id) ON DELETE RESTRICT,
  CHECK (num_nulls(published_by_user_id, published_at, publication_reason, publication_request_id, publication_request_hash) IN (0,5))
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.project_estimate_schedule_drafts'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.project_estimate_schedule_drafts TO fieldline_app, fieldline_platform;
--> statement-breakpoint
GRANT UPDATE (revision, published_by_user_id, published_at, publication_reason, publication_request_id, publication_request_hash)
  ON enterprise_suite.project_estimate_schedule_drafts TO fieldline_app, fieldline_platform;
