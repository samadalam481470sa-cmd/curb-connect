CREATE TABLE enterprise_suite.project_estimate_pricing_calculations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  estimate_revision_id uuid NOT NULL,
  used_estimate_version integer NOT NULL CHECK (used_estimate_version > 0),
  saved_estimate_version integer NOT NULL CHECK (saved_estimate_version = used_estimate_version + 1),
  calculation jsonb NOT NULL CHECK (jsonb_typeof(calculation) = 'object'),
  created_by_user_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, estimate_revision_id, client_request_id),
  UNIQUE (org_id, project_id, estimate_revision_id, saved_estimate_version),
  FOREIGN KEY (org_id, project_id, estimate_revision_id)
    REFERENCES enterprise_suite.project_estimate_revisions(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.project_estimate_pricing_calculations'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.project_estimate_pricing_calculations TO fieldline_app, fieldline_platform;
