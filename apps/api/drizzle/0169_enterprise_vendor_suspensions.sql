CREATE TABLE enterprise_suite.vendor_suspensions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  qualification_decision_id uuid NOT NULL,
  reason_code text NOT NULL CHECK (reason_code IN ('credential','safety','quality','policy','other')),
  note text NOT NULL CHECK (length(note) BETWEEN 5 AND 1000),
  remediation_plan text CHECK (remediation_plan IS NULL OR length(remediation_plan) BETWEEN 5 AND 1000),
  review_at timestamptz,
  suspended_by_user_id uuid NOT NULL,
  suspended_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  FOREIGN KEY (org_id, vendor_id, qualification_decision_id)
    REFERENCES enterprise_suite.vendor_qualification_decisions(org_id, vendor_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, vendor_id),
  UNIQUE (org_id, vendor_id, client_request_id)
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_suspensions'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.vendor_suspensions TO fieldline_app, fieldline_platform;
