CREATE TABLE enterprise_suite.bid_fx_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  source_currency varchar(3) NOT NULL CHECK (source_currency ~ '^[A-Z]{3}$'),
  target_currency varchar(3) NOT NULL CHECK (target_currency ~ '^[A-Z]{3}$' AND target_currency <> source_currency),
  effective_on date NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  rate numeric(20, 12) NOT NULL CHECK (rate > 0),
  source_reference varchar(300) NOT NULL CHECK (length(trim(source_reference)) >= 4),
  approval_reason varchar(700) NOT NULL CHECK (length(trim(approval_reason)) >= 5),
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE (org_id, source_currency, target_currency, effective_on, revision),
  UNIQUE (org_id, client_request_id)
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_fx_rates'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.bid_fx_rates TO fieldline_app, fieldline_platform;
