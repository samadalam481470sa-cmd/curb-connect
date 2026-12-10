CREATE TABLE enterprise_suite.vendor_profile_sharing_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  owner_org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  partner_org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  connection_id uuid NOT NULL,
  pair_key uuid NOT NULL,
  connection_revision integer NOT NULL CHECK (connection_revision >= 0),
  partner_revision integer NOT NULL CHECK (partner_revision >= 0),
  revision integer NOT NULL CHECK (revision > 0),
  fields text[] NOT NULL CHECK (fields <@ ARRAY['legal_name','trades','service_regions']::text[]),
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  FOREIGN KEY (org_id, vendor_id) REFERENCES enterprise_suite.vendor_onboarding_invites(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, vendor_id, profile_id) REFERENCES enterprise_suite.vendor_onboarding_profile_revisions(org_id, vendor_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, vendor_id, connection_id, revision),
  UNIQUE (org_id, vendor_id, client_request_id),
  CHECK (owner_org_id <> partner_org_id)
);
--> statement-breakpoint
CREATE INDEX vendor_profile_sharing_partner_idx ON enterprise_suite.vendor_profile_sharing_revisions(partner_org_id, org_id, vendor_id, connection_id, revision DESC);
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_profile_sharing_revisions'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.vendor_profile_sharing_revisions TO fieldline_platform;
