CREATE TABLE enterprise_suite.project_estimate_proposal_packets (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  estimate_revision_id uuid NOT NULL,
  estimate_version integer NOT NULL CHECK (estimate_version > 0),
  approval_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  recipient_grant_id uuid NOT NULL,
  recipient_name text NOT NULL,
  recipient_email_hash varchar(64),
  number varchar(40) NOT NULL,
  valid_until date NOT NULL,
  pdf_bytes bytea NOT NULL CHECK (octet_length(pdf_bytes) > 0),
  pdf_sha256 varchar(64) NOT NULL CHECK (pdf_sha256 ~ '^[0-9a-f]{64}$'),
  token_hash varchar(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  delivery text NOT NULL CHECK (delivery IN ('not_connected', 'queued', 'processing', 'confirmed', 'failed', 'unknown')),
  delivery_updated_at timestamptz NOT NULL DEFAULT now(),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  accepted_at timestamptz,
  acceptance_request_id uuid,
  UNIQUE (org_id, project_id, estimate_revision_id),
  UNIQUE (org_id, number),
  CHECK ((accepted_at IS NULL) = (acceptance_request_id IS NULL)),
  FOREIGN KEY (org_id, project_id, estimate_revision_id, approval_id)
    REFERENCES enterprise_suite.project_estimate_proposal_approvals(org_id, project_id, estimate_revision_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, project_id, recipient_id, recipient_grant_id)
    REFERENCES enterprise_suite.media_homeowner_recipients(org_id, project_id, contact_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.project_estimate_proposal_packets'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.project_estimate_proposal_packets TO fieldline_app, fieldline_platform;
--> statement-breakpoint
GRANT UPDATE (delivery, delivery_updated_at, accepted_at, acceptance_request_id)
  ON enterprise_suite.project_estimate_proposal_packets TO fieldline_platform;
--> statement-breakpoint
CREATE FUNCTION enterprise_suite.keep_project_proposal_acceptance()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.accepted_at IS NOT NULL AND
    (NEW.accepted_at, NEW.acceptance_request_id) IS DISTINCT FROM (OLD.accepted_at, OLD.acceptance_request_id) THEN
    RAISE EXCEPTION 'Project proposal acceptance is immutable';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER keep_project_proposal_acceptance
BEFORE UPDATE ON enterprise_suite.project_estimate_proposal_packets
FOR EACH ROW EXECUTE FUNCTION enterprise_suite.keep_project_proposal_acceptance();
