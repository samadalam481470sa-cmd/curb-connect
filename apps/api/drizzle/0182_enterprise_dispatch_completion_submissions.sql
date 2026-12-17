ALTER TABLE enterprise_suite.dispatch_approval_requests
  ADD COLUMN completion_checklist jsonb CHECK (jsonb_typeof(completion_checklist) = 'object');

CREATE TABLE enterprise_suite.dispatch_completion_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  contractor_org_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  field_revision integer NOT NULL CHECK (field_revision > 0),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 5 AND 3000),
  checklist_results jsonb NOT NULL CHECK (jsonb_typeof(checklist_results) = 'array'),
  submitted_by_user_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  device_recorded_at timestamptz NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  CHECK (org_id <> contractor_org_id),
  UNIQUE (org_id, project_id, reservation_id, revision),
  UNIQUE (contractor_org_id, submitted_by_user_id, client_request_id),
  FOREIGN KEY (org_id, project_id, reservation_id)
    REFERENCES enterprise_suite.dispatch_crew_reservations(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_completion_submissions'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.dispatch_completion_submissions TO fieldline_platform;
