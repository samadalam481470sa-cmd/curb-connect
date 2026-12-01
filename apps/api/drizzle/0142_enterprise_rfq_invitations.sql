CREATE TABLE enterprise_suite.bid_vendor_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  vendor_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  name varchar(180) NOT NULL,
  recipient_email varchar(254) NOT NULL,
  trade_ids uuid[] NOT NULL CHECK (cardinality(trade_ids) BETWEEN 1 AND 30),
  regions varchar(6)[] NOT NULL CHECK (cardinality(regions) BETWEEN 1 AND 20),
  insurance_valid_through date,
  insurance_review_reference varchar(300) NOT NULL,
  invitation_consent boolean NOT NULL,
  consent_reference varchar(300) NOT NULL,
  approval_reason varchar(700) NOT NULL,
  reviewed_by_user_id uuid NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  CHECK (insurance_valid_through IS NULL OR length(trim(insurance_review_reference)) > 0),
  CHECK (NOT invitation_consent OR length(trim(consent_reference)) > 0),
  UNIQUE (org_id, vendor_id, revision),
  UNIQUE (org_id, vendor_id, id),
  UNIQUE (org_id, client_request_id)
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_markets (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  region varchar(6) NOT NULL CHECK (region ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, project_id, package_id),
  UNIQUE (org_id, project_id, package_id, region),
  FOREIGN KEY (org_id, project_id, package_id) REFERENCES enterprise_suite.bid_reviewed_rfqs (org_id, project_id, package_id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  region varchar(6) NOT NULL,
  vendor_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  profile_revision integer NOT NULL CHECK (profile_revision > 0),
  vendor_name varchar(180) NOT NULL,
  recipient_email varchar(254) NOT NULL,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, project_id, package_id, vendor_id),
  UNIQUE (org_id, project_id, package_id, recipient_email),
  UNIQUE (org_id, project_id, package_id, id),
  FOREIGN KEY (org_id, project_id, package_id, region) REFERENCES enterprise_suite.bid_rfq_markets (org_id, project_id, package_id, region) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, vendor_id, profile_id) REFERENCES enterprise_suite.bid_vendor_profiles (org_id, vendor_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_invitation_requests (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  created_by_user_id uuid NOT NULL,
  invitation_ids uuid[] NOT NULL CHECK (cardinality(invitation_ids) BETWEEN 1 AND 50),
  PRIMARY KEY (org_id, project_id, package_id, client_request_id),
  FOREIGN KEY (org_id, project_id, package_id) REFERENCES enterprise_suite.bid_rfq_markets (org_id, project_id, package_id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_vendor_profiles'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_markets'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_invitations'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_invitation_requests'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.bid_vendor_profiles, enterprise_suite.bid_rfq_markets, enterprise_suite.bid_rfq_invitations, enterprise_suite.bid_rfq_invitation_requests TO fieldline_app, fieldline_platform;
