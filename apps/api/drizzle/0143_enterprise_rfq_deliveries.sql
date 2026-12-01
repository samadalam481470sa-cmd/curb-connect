ALTER TABLE enterprise_suite.bid_reviewed_rfq_issues
  ADD UNIQUE (org_id, project_id, package_id, id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  token_hash varchar(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  delivery varchar(20) NOT NULL DEFAULT 'queued' CHECK (delivery IN ('queued','processing','confirmed','failed','unknown','not_connected')),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, package_id, invitation_id),
  FOREIGN KEY (org_id, project_id, package_id, invitation_id) REFERENCES enterprise_suite.bid_rfq_invitations (org_id, project_id, package_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, package_id, issue_id) REFERENCES enterprise_suite.bid_reviewed_rfq_issues (org_id, project_id, package_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_delivery_requests (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  created_by_user_id uuid NOT NULL,
  delivery_ids uuid[] NOT NULL CHECK (cardinality(delivery_ids) BETWEEN 1 AND 50),
  PRIMARY KEY (org_id, project_id, package_id, client_request_id),
  FOREIGN KEY (org_id, project_id, package_id) REFERENCES enterprise_suite.bid_reviewed_rfqs (org_id, project_id, package_id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_deliveries'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_delivery_requests'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.bid_rfq_deliveries, enterprise_suite.bid_rfq_delivery_requests TO fieldline_app, fieldline_platform;
GRANT UPDATE (delivery, updated_at) ON enterprise_suite.bid_rfq_deliveries TO fieldline_platform;
