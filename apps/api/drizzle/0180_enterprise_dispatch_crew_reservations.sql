ALTER TABLE enterprise_suite.dispatch_offer_responses
  ADD CONSTRAINT dispatch_offer_responses_tenant_id_key UNIQUE (org_id, project_id, id);

CREATE TABLE enterprise_suite.dispatch_crew_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  response_id uuid NOT NULL,
  contractor_org_id uuid NOT NULL,
  crew_id uuid NOT NULL,
  schedule_revision integer NOT NULL CHECK (schedule_revision > 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  crew_name text NOT NULL,
  notes text,
  confirmed_by_user_id uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  client_request_id uuid NOT NULL,
  CHECK (ends_at > starts_at),
  CHECK (org_id <> contractor_org_id),
  CHECK (notes IS NULL OR length(notes) <= 2000),
  UNIQUE (org_id, project_id, response_id, schedule_revision),
  UNIQUE (contractor_org_id, client_request_id),
  FOREIGN KEY (org_id, project_id, response_id)
    REFERENCES enterprise_suite.dispatch_offer_responses(org_id, project_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (contractor_org_id, crew_id)
    REFERENCES public.crews(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX dispatch_crew_reservations_interval_idx
  ON enterprise_suite.dispatch_crew_reservations(contractor_org_id, crew_id, starts_at, ends_at);
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_crew_reservations'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.dispatch_crew_reservations TO fieldline_platform;
