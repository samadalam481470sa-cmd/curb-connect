ALTER TABLE enterprise_suite.vendor_onboarding_invites ADD COLUMN claimed_by_user_id uuid;
UPDATE enterprise_suite.vendor_onboarding_invites AS invite
  SET claimed_by_user_id = profile.submitted_by_user_id
  FROM (
    SELECT DISTINCT ON (org_id, vendor_id) org_id, vendor_id, submitted_by_user_id
    FROM enterprise_suite.vendor_onboarding_profile_revisions
    ORDER BY org_id, vendor_id, revision
  ) AS profile
  WHERE invite.org_id = profile.org_id AND invite.id = profile.vendor_id;
GRANT UPDATE (claimed_by_user_id) ON enterprise_suite.vendor_onboarding_invites TO fieldline_platform;
--> statement-breakpoint
CREATE TABLE enterprise_suite.vendor_compliance_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  owner_user_id uuid NOT NULL,
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 120),
  content_type text NOT NULL CHECK (content_type IN ('application/pdf','image/png','image/jpeg')),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 4194304),
  sha256_hex varchar(64) NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  scanned_at timestamptz NOT NULL,
  client_request_id uuid NOT NULL,
  FOREIGN KEY (org_id, vendor_id) REFERENCES enterprise_suite.vendor_onboarding_invites(org_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, vendor_id, id),
  UNIQUE (org_id, vendor_id, client_request_id)
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.vendor_compliance_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  upload_id uuid NOT NULL,
  document_type text NOT NULL CHECK (document_type IN ('insurance','license','w9','safety')),
  revision integer NOT NULL CHECK (revision > 0),
  expires_on date,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  CHECK (document_type NOT IN ('insurance','license','safety') OR expires_on IS NOT NULL),
  FOREIGN KEY (org_id, vendor_id, upload_id)
    REFERENCES enterprise_suite.vendor_compliance_uploads(org_id, vendor_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, vendor_id, document_type, revision),
  UNIQUE (org_id, vendor_id, upload_id),
  UNIQUE (org_id, vendor_id, client_request_id)
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_compliance_uploads'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_compliance_credentials'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.vendor_compliance_uploads TO fieldline_platform;
GRANT SELECT, INSERT ON enterprise_suite.vendor_compliance_credentials TO fieldline_platform;
GRANT SELECT ON enterprise_suite.vendor_compliance_uploads, enterprise_suite.vendor_compliance_credentials TO fieldline_app;
--> statement-breakpoint
ALTER TABLE enterprise_suite.vendor_compliance_credentials
  ADD CONSTRAINT enterprise_vendor_compliance_credential_org_id_ux UNIQUE (org_id, vendor_id, id);
CREATE TABLE enterprise_suite.vendor_compliance_review_tasks (
  credential_id uuid PRIMARY KEY,
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  assigned_to_user_id uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, vendor_id, credential_id)
    REFERENCES enterprise_suite.vendor_compliance_credentials(org_id, vendor_id, id) ON DELETE RESTRICT
);
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_compliance_review_tasks'::regclass);
GRANT SELECT ON enterprise_suite.vendor_compliance_review_tasks TO fieldline_app, fieldline_platform;
GRANT INSERT ON enterprise_suite.vendor_compliance_review_tasks TO fieldline_platform;
