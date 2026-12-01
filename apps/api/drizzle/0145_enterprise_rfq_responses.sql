ALTER TABLE enterprise_suite.bid_rfq_deliveries
  ADD UNIQUE (org_id, project_id, package_id, invitation_id, id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 60),
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor BETWEEN 1 AND 1000000000000),
  tax_minor bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor bigint NOT NULL CHECK (total_minor = subtotal_minor + tax_minor AND total_minor <= 1000000000000),
  inclusions text[] NOT NULL CHECK (cardinality(inclusions) <= 30),
  exclusions text[] NOT NULL CHECK (cardinality(exclusions) <= 30),
  lead_time_days integer NOT NULL CHECK (lead_time_days BETWEEN 0 AND 3650),
  valid_until date NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE (org_id, project_id, package_id, invitation_id, revision),
  UNIQUE (org_id, project_id, package_id, invitation_id, client_request_id),
  UNIQUE (org_id, project_id, package_id, invitation_id, id),
  FOREIGN KEY (org_id, project_id, package_id, invitation_id, delivery_id) REFERENCES enterprise_suite.bid_rfq_deliveries (org_id, project_id, package_id, invitation_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE enterprise_suite.bid_rfq_response_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  package_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  response_id uuid NOT NULL,
  "position" integer NOT NULL CHECK ("position" BETWEEN 0 AND 2),
  filename varchar(120) NOT NULL,
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 2097152),
  sha256_hex varchar(64) NOT NULL CHECK (sha256_hex ~ '^[a-f0-9]{64}$'),
  pdf_bytes bytea NOT NULL CHECK (octet_length(pdf_bytes) = bytes),
  UNIQUE (response_id, "position"),
  FOREIGN KEY (org_id, project_id, package_id, invitation_id, response_id) REFERENCES enterprise_suite.bid_rfq_responses (org_id, project_id, package_id, invitation_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_responses'::regclass);
SELECT fieldline_enable_tenant_rls('enterprise_suite.bid_rfq_response_attachments'::regclass);
--> statement-breakpoint
GRANT SELECT ON enterprise_suite.bid_rfq_responses, enterprise_suite.bid_rfq_response_attachments TO fieldline_app;
GRANT SELECT, INSERT ON enterprise_suite.bid_rfq_responses, enterprise_suite.bid_rfq_response_attachments TO fieldline_platform;
