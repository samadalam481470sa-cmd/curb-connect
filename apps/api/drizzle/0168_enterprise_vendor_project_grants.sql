ALTER TABLE enterprise_suite.vendor_qualification_decisions
  ADD CONSTRAINT enterprise_vendor_qualification_decision_org_id_ux UNIQUE (org_id, vendor_id, id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.vendor_project_assignment_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  market_region varchar(6) NOT NULL,
  accepting_assignments boolean NOT NULL,
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 200),
  manager_membership_id uuid,
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  request_hash varchar(64) NOT NULL,
  client_request_id uuid NOT NULL,
  FOREIGN KEY (org_id, project_id) REFERENCES enterprise_suite.projects(org_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, project_id, id),
  UNIQUE (org_id, project_id, revision),
  UNIQUE (org_id, project_id, client_request_id)
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.vendor_project_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  trade_id uuid NOT NULL,
  scope_grant text NOT NULL CHECK (scope_grant IN ('project_summary','trade_scope')),
  policy_id uuid NOT NULL,
  qualification_decision_id uuid NOT NULL,
  project_name text NOT NULL,
  vendor_legal_name text NOT NULL,
  trade_name text NOT NULL,
  approved_trade_scope text,
  approved_trade_revision integer NOT NULL CHECK (approved_trade_revision > 0),
  assignment_reason text NOT NULL CHECK (length(assignment_reason) BETWEEN 5 AND 500),
  assigned_by_user_id uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  request_hash varchar(64) NOT NULL,
  client_request_id uuid NOT NULL,
  FOREIGN KEY (org_id, project_id, policy_id)
    REFERENCES enterprise_suite.vendor_project_assignment_policies(org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, vendor_id, qualification_decision_id)
    REFERENCES enterprise_suite.vendor_qualification_decisions(org_id, vendor_id, id) ON DELETE RESTRICT,
  CHECK (scope_grant = 'trade_scope' OR approved_trade_scope IS NULL),
  UNIQUE (org_id, project_id, vendor_id, trade_id),
  UNIQUE (org_id, project_id, client_request_id)
);
--> statement-breakpoint
CREATE INDEX enterprise_vendor_project_assignment_owner_ix
  ON enterprise_suite.vendor_project_assignments(org_id, vendor_id, assigned_at DESC);
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_project_assignment_policies'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_project_assignments'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.vendor_project_assignment_policies, enterprise_suite.vendor_project_assignments TO fieldline_app, fieldline_platform;
