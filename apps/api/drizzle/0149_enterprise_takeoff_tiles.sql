ALTER TABLE enterprise_suite.takeoff_plan_sheets
  ADD UNIQUE (org_id, project_id, plan_id, id, source_version_id);
--> statement-breakpoint
CREATE TABLE enterprise_suite.takeoff_tile_preparations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  sheet_id uuid NOT NULL,
  source_version_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  state varchar(15) NOT NULL CHECK (state IN ('queued','processing','ready','failed')),
  error_code varchar(40),
  manifest jsonb,
  object_generation uuid,
  request_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  requested_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'ready') = (manifest IS NOT NULL AND object_generation IS NOT NULL)),
  CHECK ((state = 'failed') = (error_code IS NOT NULL)),
  CHECK (manifest IS NULL OR jsonb_typeof(manifest) = 'object'),
  UNIQUE (org_id, project_id, plan_id, sheet_id),
  FOREIGN KEY (org_id, project_id, plan_id, sheet_id, source_version_id)
    REFERENCES enterprise_suite.takeoff_plan_sheets(org_id, project_id, plan_id, id, source_version_id)
    ON DELETE RESTRICT
);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('enterprise_suite.takeoff_tile_preparations'::regclass);
--> statement-breakpoint
GRANT SELECT, INSERT ON enterprise_suite.takeoff_tile_preparations TO fieldline_app, fieldline_platform;
GRANT UPDATE (state, error_code, revision, request_id, request_hash, requested_by_user_id, updated_at)
  ON enterprise_suite.takeoff_tile_preparations TO fieldline_app;
GRANT UPDATE (state, error_code, revision, manifest, object_generation, updated_at)
  ON enterprise_suite.takeoff_tile_preparations TO fieldline_platform;
