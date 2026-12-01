ALTER TABLE enterprise_suite.vendor_onboarding_profile_revisions
  ADD CONSTRAINT enterprise_vendor_onboarding_profile_id_ux UNIQUE (org_id, vendor_id, id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.vendor_qualification_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vendor_id uuid NOT NULL,
  qualification_revision_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  note text NOT NULL CHECK (length(note) BETWEEN 5 AND 1000),
  risk_disposition text NOT NULL CHECK (risk_disposition IN ('acceptable','conditions_met','unacceptable')),
  risk_review_reference text NOT NULL CHECK (length(risk_review_reference) BETWEEN 5 AND 500),
  reviewed_credentials jsonb NOT NULL CHECK (jsonb_typeof(reviewed_credentials) = 'array' AND jsonb_array_length(reviewed_credentials) <= 4),
  next_review_on date,
  decided_by_user_id uuid NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  CHECK (decision <> 'approved' OR (next_review_on IS NOT NULL AND risk_disposition <> 'unacceptable')),
  FOREIGN KEY (org_id, vendor_id, qualification_revision_id)
    REFERENCES enterprise_suite.vendor_onboarding_profile_revisions(org_id, vendor_id, id) ON DELETE RESTRICT,
  UNIQUE (org_id, vendor_id, revision),
  UNIQUE (org_id, vendor_id, client_request_id)
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_qualification_decisions'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.vendor_qualification_decisions TO fieldline_app, fieldline_platform;
