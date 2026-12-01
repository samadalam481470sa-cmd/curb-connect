CREATE TABLE enterprise_suite.bid_rfq_outcomes (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  response_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('selected', 'declined')),
  PRIMARY KEY (org_id, project_id, package_id, invitation_id),
  FOREIGN KEY (org_id, project_id, package_id) REFERENCES enterprise_suite.bid_approved_awards (org_id, project_id, package_id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, package_id, invitation_id, response_id) REFERENCES enterprise_suite.bid_rfq_responses (org_id, project_id, package_id, invitation_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_outcomes'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.bid_rfq_outcomes TO fieldline_app, fieldline_platform;
