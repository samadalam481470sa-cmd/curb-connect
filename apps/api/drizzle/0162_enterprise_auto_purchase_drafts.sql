CREATE TABLE enterprise_suite.bid_auto_purchase_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  enabled boolean NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 3 AND 700),
  client_request_id uuid NOT NULL,
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, revision),
  UNIQUE (org_id, client_request_id)
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_auto_purchase_policies'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.bid_auto_purchase_policies TO fieldline_app, fieldline_platform;
--> statement-breakpoint
ALTER TABLE enterprise_suite.bid_award_approvals ADD COLUMN auto_draft_delivery_address_id uuid,
  ADD FOREIGN KEY (org_id, project_id, auto_draft_delivery_address_id)
    REFERENCES enterprise_suite.purchase_delivery_addresses(org_id, project_id, id) ON DELETE RESTRICT;
