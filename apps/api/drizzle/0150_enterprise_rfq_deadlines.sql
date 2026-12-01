CREATE TABLE enterprise_suite.bid_rfq_deadline_extensions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  previous_due_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL CHECK (due_at > previous_due_at),
  due_on date NOT NULL,
  reason varchar(700) NOT NULL CHECK (length(trim(reason)) >= 5),
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  UNIQUE (org_id, project_id, package_id, revision),
  UNIQUE (org_id, project_id, package_id, client_request_id),
  FOREIGN KEY (org_id, project_id, package_id, issue_id) REFERENCES enterprise_suite.bid_reviewed_rfq_issues (org_id, project_id, package_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_deadline_extensions'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.bid_rfq_deadline_extensions TO fieldline_app, fieldline_platform;
