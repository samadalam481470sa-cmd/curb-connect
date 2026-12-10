CREATE TABLE enterprise_suite.dispatch_approval_policies (
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  separate_spend_above_minor bigint NOT NULL CHECK (separate_spend_above_minor >= 0),
  reason text NOT NULL,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, revision)
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.dispatch_approval_requests (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  draft_revision integer NOT NULL,
  policy_revision integer NOT NULL,
  requires_spend_approval boolean NOT NULL,
  budget_snapshot jsonb NOT NULL CHECK (jsonb_typeof(budget_snapshot) = 'object'),
  recipient_manifest jsonb NOT NULL CHECK (jsonb_typeof(recipient_manifest) = 'object'),
  pdf_sha256 varchar(64) NOT NULL CHECK (pdf_sha256 ~ '^[a-f0-9]{64}$'),
  pdf_bytes bytea NOT NULL CHECK (octet_length(pdf_bytes) BETWEEN 1 AND 4194304),
  requested_by_user_id uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  PRIMARY KEY (org_id, project_id, draft_id, draft_revision),
  FOREIGN KEY (org_id, project_id, draft_id, draft_revision)
    REFERENCES enterprise_suite.dispatch_draft_revisions(org_id, project_id, draft_id, revision) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, policy_revision)
    REFERENCES enterprise_suite.dispatch_approval_policies(org_id, revision) ON DELETE RESTRICT,
  UNIQUE (org_id, project_id, client_request_id)
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.dispatch_approval_decisions (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  draft_revision integer NOT NULL,
  step text NOT NULL CHECK (step IN ('work_order', 'spend')),
  outcome text NOT NULL CHECK (outcome IN ('approved', 'returned')),
  reason text NOT NULL,
  decided_by_user_id uuid NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  PRIMARY KEY (org_id, project_id, draft_id, draft_revision, step),
  FOREIGN KEY (org_id, project_id, draft_id, draft_revision)
    REFERENCES enterprise_suite.dispatch_approval_requests(org_id, project_id, draft_id, draft_revision) ON DELETE RESTRICT,
  UNIQUE (org_id, project_id, client_request_id)
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_approval_policies'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_approval_requests'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_approval_decisions'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.dispatch_approval_policies, enterprise_suite.dispatch_approval_requests,
  enterprise_suite.dispatch_approval_decisions TO fieldline_app, fieldline_platform;
