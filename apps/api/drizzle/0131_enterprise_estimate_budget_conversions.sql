ALTER TABLE enterprise_suite.project_estimate_proposal_packets
  ADD UNIQUE (org_id, project_id, estimate_revision_id, id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.project_estimate_budget_conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  estimate_revision_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  budget_id uuid NOT NULL,
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  created_by_user_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  client_request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id),
  UNIQUE (org_id, project_id, proposal_id),
  FOREIGN KEY (org_id, project_id, estimate_revision_id, proposal_id)
    REFERENCES enterprise_suite.project_estimate_proposal_packets(org_id, project_id, estimate_revision_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, budget_id)
    REFERENCES enterprise_suite.finance_budget_baselines(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.project_estimate_budget_conversions'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.project_estimate_budget_conversions TO fieldline_app, fieldline_platform;
