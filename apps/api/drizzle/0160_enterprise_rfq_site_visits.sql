ALTER TABLE enterprise_suite.bid_reviewed_rfqs
  ADD COLUMN site_visit_required boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE enterprise_suite.bid_rfq_responses
  ADD COLUMN site_visit_confirmation text CHECK (site_visit_confirmation IN ('attended', 'waived'));
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_site_visit_waivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  package_revision integer NOT NULL CHECK (package_revision > 0),
  reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 700),
  client_request_id uuid NOT NULL,
  approved_by_user_id uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, package_id, invitation_id),
  UNIQUE (org_id, project_id, package_id, client_request_id),
  FOREIGN KEY (org_id, project_id, package_id, invitation_id)
    REFERENCES enterprise_suite.bid_rfq_invitations(org_id, project_id, package_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_site_visit_waivers'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.bid_rfq_site_visit_waivers TO fieldline_app, fieldline_platform;
