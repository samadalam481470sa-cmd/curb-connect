CREATE TABLE enterprise_suite.bid_rfq_review_sources (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  response_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  package_revision integer NOT NULL CHECK (package_revision > 1),
  prepared_by_user_id uuid NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, project_id, package_id, response_id),
  UNIQUE (org_id, project_id, package_id, quote_id),
  FOREIGN KEY (org_id, project_id, package_id, quote_id) REFERENCES enterprise_suite.bid_quotes (org_id, project_id, package_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, package_id, invitation_id, response_id) REFERENCES enterprise_suite.bid_rfq_responses (org_id, project_id, package_id, invitation_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_review_sources'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.bid_rfq_review_sources TO fieldline_app, fieldline_platform;
