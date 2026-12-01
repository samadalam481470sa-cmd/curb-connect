ALTER TABLE enterprise_suite.vendor_onboarding_invites ADD CONSTRAINT enterprise_vendor_onboarding_invite_org_ux UNIQUE (org_id, id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.vendor_onboarding_profile_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  legal_name text NOT NULL CHECK (length(legal_name) BETWEEN 2 AND 180),
  dba text CHECK (dba IS NULL OR length(dba) BETWEEN 2 AND 180),
  contacts jsonb NOT NULL CHECK (jsonb_typeof(contacts) = 'array' AND jsonb_array_length(contacts) BETWEEN 1 AND 20),
  trades jsonb NOT NULL CHECK (jsonb_typeof(trades) = 'array' AND jsonb_array_length(trades) BETWEEN 1 AND 30),
  regions jsonb NOT NULL CHECK (jsonb_typeof(regions) = 'array' AND jsonb_array_length(regions) BETWEEN 1 AND 30),
  submitted_by_user_id uuid NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  FOREIGN KEY (org_id, vendor_id) REFERENCES enterprise_suite.vendor_onboarding_invites(org_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, vendor_id, revision),
  UNIQUE (org_id, vendor_id, client_request_id)
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_onboarding_profile_revisions'::regclass);
GRANT SELECT ON enterprise_suite.vendor_onboarding_profile_revisions TO fieldline_app, fieldline_platform;
GRANT INSERT ON enterprise_suite.vendor_onboarding_profile_revisions TO fieldline_platform;
