CREATE TABLE enterprise_suite.vendor_expiry_warning_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision > 0),
  enabled boolean NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  UNIQUE (org_id, revision),
  UNIQUE (org_id, client_request_id)
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.vendor_credential_expiry_warnings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  qualification_decision_id uuid NOT NULL,
  credential_id uuid NOT NULL,
  lead_days integer NOT NULL CHECK (lead_days IN (60,30,14,7)),
  expires_on date NOT NULL,
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','delivered','skipped')),
  settled_at timestamptz,
  FOREIGN KEY (org_id, vendor_id, qualification_decision_id)
    REFERENCES enterprise_suite.vendor_qualification_decisions(org_id, vendor_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, vendor_id, credential_id)
    REFERENCES enterprise_suite.vendor_compliance_credentials(org_id, vendor_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, vendor_id, credential_id, lead_days)
);
--> statement-breakpoint
CREATE INDEX enterprise_vendor_expiry_warnings_due_idx
  ON enterprise_suite.vendor_credential_expiry_warnings(org_id, status, scheduled_at);
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_expiry_warning_policies'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_credential_expiry_warnings'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.vendor_expiry_warning_policies, enterprise_suite.vendor_credential_expiry_warnings TO fieldline_app, fieldline_platform;
GRANT UPDATE (status, settled_at) ON enterprise_suite.vendor_credential_expiry_warnings TO fieldline_platform;
