CREATE TABLE enterprise_suite.vendor_onboarding_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  legal_name text NOT NULL CHECK (length(legal_name) BETWEEN 2 AND 180),
  normalized_name text NOT NULL,
  contact_email text NOT NULL CHECK (length(contact_email) BETWEEN 3 AND 254),
  verification_reference text NOT NULL CHECK (length(verification_reference) BETWEEN 5 AND 300),
  trades jsonb NOT NULL CHECK (jsonb_typeof(trades) = 'array' AND jsonb_array_length(trades) BETWEEN 1 AND 30),
  token_hash varchar(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  invited_by_user_id uuid NOT NULL,
  invited_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > invited_at),
  delivery text NOT NULL DEFAULT 'queued'
    CHECK (delivery IN ('queued','processing','confirmed','failed','unknown','not_connected')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, client_request_id)
);
--> statement-breakpoint
CREATE INDEX enterprise_vendor_onboarding_contact_idx
  ON enterprise_suite.vendor_onboarding_invites(org_id,contact_email,expires_at);
CREATE INDEX enterprise_vendor_onboarding_name_idx
  ON enterprise_suite.vendor_onboarding_invites(org_id,normalized_name,expires_at);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.vendor_onboarding_invites'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.vendor_onboarding_invites TO fieldline_app, fieldline_platform;
GRANT UPDATE (delivery, updated_at) ON enterprise_suite.vendor_onboarding_invites TO fieldline_platform;
