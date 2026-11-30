CREATE TABLE enterprise_suite.project_estimate_questionnaires (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  estimate_revision_id uuid NOT NULL,
  questionnaire_revision_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  recipient_grant_id uuid NOT NULL,
  recipient_name text NOT NULL,
  name text NOT NULL,
  questions jsonb NOT NULL CHECK (jsonb_typeof(questions) = 'array' AND jsonb_array_length(questions) BETWEEN 1 AND 100),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  token_hash varchar(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL,
  created_by_user_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  completed_by_user_id uuid,
  completion_reason text,
  missing_required_exception text,
  scope_suggestions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(scope_suggestions) = 'array'),
  completion_request_id uuid,
  completion_request_hash varchar(64),
  UNIQUE (org_id, project_id, id),
  UNIQUE (org_id, project_id, estimate_revision_id, client_request_id),
  FOREIGN KEY (org_id, project_id, estimate_revision_id)
    REFERENCES enterprise_suite.project_estimate_revisions(org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, questionnaire_revision_id)
    REFERENCES enterprise_suite.sales_estimate_template_revisions(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, recipient_id, recipient_grant_id)
    REFERENCES enterprise_suite.media_homeowner_recipients(org_id, project_id, contact_id, id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK (num_nulls(completed_at, completed_by_user_id, completion_reason, completion_request_id, completion_request_hash) IN (0, 5))
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.project_estimate_questionnaire_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  questionnaire_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 1),
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'array'),
  missing_required_keys text[] NOT NULL,
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, questionnaire_id, revision),
  UNIQUE (org_id, project_id, questionnaire_id, client_request_id),
  FOREIGN KEY (org_id, project_id, questionnaire_id)
    REFERENCES enterprise_suite.project_estimate_questionnaires(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.project_estimate_questionnaires'::regclass);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.project_estimate_questionnaire_responses'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.project_estimate_questionnaires,
  enterprise_suite.project_estimate_questionnaire_responses TO fieldline_app, fieldline_platform;
--> statement-breakpoint
GRANT UPDATE (revision, completed_at, completed_by_user_id, completion_reason, missing_required_exception, scope_suggestions, completion_request_id, completion_request_hash)
  ON enterprise_suite.project_estimate_questionnaires TO fieldline_app, fieldline_platform;
