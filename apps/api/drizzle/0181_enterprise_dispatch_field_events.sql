ALTER TABLE enterprise_suite.dispatch_crew_reservations
  ADD CONSTRAINT dispatch_crew_reservations_tenant_id_key UNIQUE (org_id, project_id, id);

CREATE TABLE enterprise_suite.dispatch_field_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  contractor_org_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  action text NOT NULL CHECK (action IN ('start', 'add_note', 'block')),
  status text NOT NULL CHECK (status IN ('in_progress', 'blocked')),
  note text,
  actor_user_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  device_recorded_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (org_id <> contractor_org_id),
  CHECK (
    (action = 'start' AND status = 'in_progress' AND note IS NULL)
    OR (action = 'add_note' AND note IS NOT NULL AND length(btrim(note)) BETWEEN 1 AND 2000)
    OR (action = 'block' AND status = 'blocked' AND note IS NOT NULL AND length(btrim(note)) BETWEEN 5 AND 2000)
  ),
  UNIQUE (org_id, project_id, reservation_id, revision),
  UNIQUE (contractor_org_id, actor_user_id, client_request_id),
  FOREIGN KEY (org_id, project_id, reservation_id)
    REFERENCES enterprise_suite.dispatch_crew_reservations(org_id, project_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.dispatch_field_events'::regclass);
GRANT SELECT, INSERT ON enterprise_suite.dispatch_field_events TO fieldline_platform;
