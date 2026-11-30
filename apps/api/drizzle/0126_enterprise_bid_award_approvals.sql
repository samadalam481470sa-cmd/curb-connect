CREATE TABLE enterprise_suite.bid_award_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  review_id uuid NOT NULL REFERENCES enterprise_suite.bid_quote_reviews(id) ON DELETE RESTRICT,
  cost_code_id uuid NOT NULL,
  checked_package_revision integer NOT NULL CHECK (checked_package_revision > 0),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  budget jsonb NOT NULL CHECK (jsonb_typeof(budget) = 'object'),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 1000),
  approved_by_user_id uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  UNIQUE (org_id, project_id, package_id, quote_id, id),
  UNIQUE (org_id, project_id, package_id, client_request_id),
  FOREIGN KEY (org_id, project_id, package_id, quote_id)
    REFERENCES enterprise_suite.bid_quotes(org_id, project_id, package_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, cost_code_id)
    REFERENCES enterprise_suite.purchase_cost_codes(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_approved_awards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  approval_id uuid NOT NULL,
  package_revision integer NOT NULL CHECK (package_revision > 1),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 1000),
  outcomes jsonb NOT NULL CHECK (jsonb_typeof(outcomes) = 'array'),
  budget jsonb NOT NULL CHECK (jsonb_typeof(budget) = 'object'),
  awarded_by_user_id uuid NOT NULL,
  awarded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, package_id),
  FOREIGN KEY (org_id, project_id, package_id, quote_id, approval_id)
    REFERENCES enterprise_suite.bid_award_approvals(org_id, project_id, package_id, quote_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_award_approvals'::regclass);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_approved_awards'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.bid_award_approvals,
  enterprise_suite.bid_approved_awards TO fieldline_app, fieldline_platform;
