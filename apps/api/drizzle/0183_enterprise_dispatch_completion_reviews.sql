ALTER TABLE enterprise_suite.dispatch_completion_submissions
  ADD CONSTRAINT dispatch_completion_submissions_tenant_id_key UNIQUE (org_id, project_id, id);

CREATE TABLE enterprise_suite.dispatch_completion_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  step text NOT NULL CHECK (step IN ('inspection', 'decision')),
  outcome text NOT NULL,
  findings text,
  reviewed_by_user_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (step = 'inspection' AND outcome IN ('passed', 'failed'))
    OR (step = 'decision' AND outcome IN ('accepted', 'rejected', 'correction_requested'))
  ),
  CHECK (
    outcome IN ('passed', 'accepted')
    OR (findings IS NOT NULL AND length(trim(findings)) BETWEEN 5 AND 3000)
  ),
  CHECK (findings IS NULL OR length(findings) <= 3000),
  UNIQUE (org_id, project_id, submission_id, step),
  UNIQUE (org_id, project_id, id),
  UNIQUE (org_id, project_id, client_request_id),
  FOREIGN KEY (org_id, project_id, submission_id)
    REFERENCES enterprise_suite.dispatch_completion_submissions(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.dispatch_completion_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  submission_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  review_id uuid NOT NULL,
  findings text NOT NULL CHECK (length(trim(findings)) BETWEEN 5 AND 3000),
  opened_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, submission_id),
  FOREIGN KEY (org_id, project_id, submission_id)
    REFERENCES enterprise_suite.dispatch_completion_submissions(org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, reservation_id)
    REFERENCES enterprise_suite.dispatch_crew_reservations(org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, review_id)
    REFERENCES enterprise_suite.dispatch_completion_reviews(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_completion_reviews'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_completion_corrections'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.dispatch_completion_reviews, enterprise_suite.dispatch_completion_corrections
  TO fieldline_platform;
