ALTER TABLE enterprise_suite.project_estimate_pricing_calculations
  ADD UNIQUE (org_id, project_id, estimate_revision_id, id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.project_estimate_proposal_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  estimate_revision_id uuid NOT NULL,
  estimate_version integer NOT NULL CHECK (estimate_version > 0),
  pricing_calculation_id uuid NOT NULL,
  template_revision_id uuid NOT NULL,
  scope jsonb NOT NULL CHECK (jsonb_typeof(scope) = 'object'),
  scope_sha256 varchar(64) NOT NULL,
  approval_reason text NOT NULL,
  approved_by_user_id uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  UNIQUE (org_id, project_id, estimate_revision_id, id),
  UNIQUE (org_id, project_id, estimate_revision_id, estimate_version),
  UNIQUE (org_id, project_id, estimate_revision_id, client_request_id),
  FOREIGN KEY (org_id, project_id, estimate_revision_id, pricing_calculation_id)
    REFERENCES enterprise_suite.project_estimate_pricing_calculations(org_id, project_id, estimate_revision_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, template_revision_id)
    REFERENCES enterprise_suite.sales_proposal_template_revisions(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.project_estimate_proposal_approvals'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.project_estimate_proposal_approvals TO fieldline_app, fieldline_platform;
