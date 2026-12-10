CREATE TABLE enterprise_suite.vendor_archives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  review_key varchar(64) NOT NULL,
  reviewed_records jsonb NOT NULL CHECK (jsonb_typeof(reviewed_records) = 'array'),
  archived_by_user_id uuid NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  FOREIGN KEY (org_id, vendor_id) REFERENCES enterprise_suite.vendor_onboarding_invites(org_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, vendor_id),
  UNIQUE (org_id, client_request_id)
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_archives'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.vendor_archives TO fieldline_app, fieldline_platform;
