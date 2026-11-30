CREATE TABLE enterprise_suite.sales_legal_template_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  name text NOT NULL,
  jurisdiction text NOT NULL,
  terms jsonb NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  approval_reason text NOT NULL,
  approved_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, client_request_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX sales_legal_template_name_revision ON enterprise_suite.sales_legal_template_revisions (org_id, lower(name), revision);
--> statement-breakpoint
CREATE TABLE enterprise_suite.sales_contract_packets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  opportunity_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  accepted_proposal_version_id uuid NOT NULL,
  template_revision_id uuid NOT NULL,
  number text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  total_minor bigint NOT NULL CHECK (total_minor >= 0),
  currency varchar(3) NOT NULL,
  recipients jsonb NOT NULL,
  snapshot jsonb NOT NULL,
  pdf_bytes bytea NOT NULL,
  pdf_sha256 varchar(64) NOT NULL CHECK (pdf_sha256 ~ '^[a-f0-9]{64}$'),
  prepared_by_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, opportunity_id, revision),
  UNIQUE (org_id, opportunity_id, client_request_id),
  FOREIGN KEY (org_id, opportunity_id) REFERENCES enterprise_suite.sales_leads(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, proposal_id) REFERENCES public.proposals(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, accepted_proposal_version_id) REFERENCES public.proposal_versions(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, template_revision_id) REFERENCES enterprise_suite.sales_legal_template_revisions(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.sales_legal_template_revisions'::regclass);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.sales_contract_packets'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.sales_legal_template_revisions, enterprise_suite.sales_contract_packets TO fieldline_app, fieldline_platform;
