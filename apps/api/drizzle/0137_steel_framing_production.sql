-- 0137: steel framing production.
--   * steel_frames: every frame/panel on a job across five stages
--     (not_fabricated -> fabricated -> loaded -> delivered -> installed).
--     Steel quantities are contractor-entered pounds; NULL means not
--     entered, never defaulted. Frames link to the job, the land house,
--     the House Studio plan (3D overlay) and a PM schedule task.
--   * steel_production_logs: entered daily production (steel produced,
--     frames completed) feeding the production dashboard. No invented
--     output: a log without a quantity counts as a log without a quantity.
--   * steel_forecasts: material forecast runs from booked frames and plan
--     takeoff assemblies. Lead time and waste are contractor-entered;
--     order_by stays NULL when either input is missing.
--   * steel_manifests + steel_manifest_frames: per-truck load manifests and
--     delivery dockets signed with a typed-name attestation (same pattern
--     as change orders; no e-sign provider).
--   * steel_machines: machine registry with entered daily capacity.
--     connection_state stays 'not_connected' — no roll-former feed is
--     connected and no machine readings are stored or faked.
CREATE TABLE public.steel_frames (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  job_id uuid NOT NULL,
  land_house_id uuid,
  studio_house_id uuid,
  schedule_task_id uuid,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  kind text NOT NULL DEFAULT 'wall_panel' CHECK (kind IN ('wall_panel','roof_truss','floor_joist','beam','column','other')),
  stage text NOT NULL DEFAULT 'not_fabricated' CHECK (stage IN ('not_fabricated','fabricated','loaded','delivered','installed')),
  planned_steel_lb numeric(18,3) CHECK (planned_steel_lb IS NULL OR planned_steel_lb >= 0),
  produced_steel_lb numeric(18,3) CHECK (produced_steel_lb IS NULL OR produced_steel_lb >= 0),
  planned_on date,
  fabricated_at timestamptz,
  loaded_at timestamptz,
  delivered_at timestamptz,
  installed_at timestamptz,
  crew_id uuid,
  machine_name text CHECK (machine_name IS NULL OR length(machine_name) BETWEEN 1 AND 120),
  position_label text CHECK (position_label IS NULL OR length(position_label) BETWEEN 1 AND 200),
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT steel_frames_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT steel_frames_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT steel_frames_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT steel_frames_land_house_id_fk FOREIGN KEY (org_id, land_house_id) REFERENCES public.land_houses(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT steel_frames_studio_house_id_fk FOREIGN KEY (org_id, studio_house_id) REFERENCES public.studio_houses(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT steel_frames_schedule_task_id_fk FOREIGN KEY (org_id, schedule_task_id) REFERENCES public.schedule_tasks(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT steel_frames_crew_id_fk FOREIGN KEY (org_id, crew_id) REFERENCES public.crews(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX steel_frames_org_id_idx ON public.steel_frames(org_id);
--> statement-breakpoint
CREATE INDEX steel_frames_org_id_job_id_stage_idx ON public.steel_frames(org_id, job_id, stage);
--> statement-breakpoint
CREATE INDEX steel_frames_org_id_studio_house_id_idx ON public.steel_frames(org_id, studio_house_id);
--> statement-breakpoint
CREATE INDEX steel_frames_org_id_planned_on_idx ON public.steel_frames(org_id, planned_on);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.steel_frames');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.steel_frames TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.steel_production_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  job_id uuid NOT NULL,
  frame_id uuid,
  log_date date NOT NULL,
  steel_produced_lb numeric(18,3) CHECK (steel_produced_lb IS NULL OR steel_produced_lb >= 0),
  frames_completed integer CHECK (frames_completed IS NULL OR frames_completed >= 0),
  crew_id uuid,
  machine_name text CHECK (machine_name IS NULL OR length(machine_name) BETWEEN 1 AND 120),
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT steel_production_logs_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT steel_production_logs_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT steel_production_logs_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT steel_production_logs_frame_id_fk FOREIGN KEY (org_id, frame_id) REFERENCES public.steel_frames(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT steel_production_logs_crew_id_fk FOREIGN KEY (org_id, crew_id) REFERENCES public.crews(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX steel_production_logs_org_id_idx ON public.steel_production_logs(org_id);
--> statement-breakpoint
CREATE INDEX steel_production_logs_org_id_job_id_log_date_idx ON public.steel_production_logs(org_id, job_id, log_date);
--> statement-breakpoint
CREATE INDEX steel_production_logs_org_id_log_date_idx ON public.steel_production_logs(org_id, log_date);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.steel_production_logs');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.steel_production_logs TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.steel_forecasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  job_id uuid NOT NULL,
  takeoff_project_id uuid,
  needed_by date,
  lead_time_days integer CHECK (lead_time_days IS NULL OR lead_time_days >= 0),
  waste_percent numeric(8,3) CHECK (waste_percent IS NULL OR (waste_percent >= 0 AND waste_percent <= 100)),
  order_by date,
  lines jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(lines) = 'array'),
  missing_inputs jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(missing_inputs) = 'array'),
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT steel_forecasts_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT steel_forecasts_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT steel_forecasts_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT steel_forecasts_takeoff_project_id_fk FOREIGN KEY (org_id, takeoff_project_id) REFERENCES public.plan_takeoff_projects(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX steel_forecasts_org_id_idx ON public.steel_forecasts(org_id);
--> statement-breakpoint
CREATE INDEX steel_forecasts_org_id_job_id_created_at_idx ON public.steel_forecasts(org_id, job_id, created_at);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.steel_forecasts');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.steel_forecasts TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.steel_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  job_id uuid NOT NULL,
  truck_asset_id uuid,
  driver_name text CHECK (driver_name IS NULL OR length(driver_name) BETWEEN 1 AND 200),
  planned_on date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','loaded','delivered','signed')),
  photo_refs jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(photo_refs) = 'array'),
  signature_name text CHECK (signature_name IS NULL OR length(signature_name) BETWEEN 1 AND 200),
  signed_at timestamptz,
  document_sha256 varchar(64) CHECK (document_sha256 IS NULL OR document_sha256 ~ '^[a-f0-9]{64}$'),
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT steel_manifests_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT steel_manifests_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT steel_manifests_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT steel_manifests_truck_asset_id_fk FOREIGN KEY (org_id, truck_asset_id) REFERENCES public.fleet_assets(org_id, id) ON DELETE RESTRICT,
  CHECK ((signed_at IS NULL) = (signature_name IS NULL))
);
--> statement-breakpoint
CREATE INDEX steel_manifests_org_id_idx ON public.steel_manifests(org_id);
--> statement-breakpoint
CREATE INDEX steel_manifests_org_id_job_id_status_idx ON public.steel_manifests(org_id, job_id, status);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.steel_manifests');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.steel_manifests TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.steel_manifest_frames (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  manifest_id uuid NOT NULL,
  frame_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT steel_manifest_frames_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT steel_manifest_frames_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT steel_manifest_frames_manifest_id_fk FOREIGN KEY (org_id, manifest_id) REFERENCES public.steel_manifests(org_id, id) ON DELETE CASCADE,
  CONSTRAINT steel_manifest_frames_frame_id_fk FOREIGN KEY (org_id, frame_id) REFERENCES public.steel_frames(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT steel_manifest_frames_org_id_manifest_id_frame_id_uq UNIQUE (org_id, manifest_id, frame_id)
);
--> statement-breakpoint
CREATE INDEX steel_manifest_frames_org_id_idx ON public.steel_manifest_frames(org_id);
--> statement-breakpoint
CREATE INDEX steel_manifest_frames_org_id_frame_id_idx ON public.steel_manifest_frames(org_id, frame_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.steel_manifest_frames');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.steel_manifest_frames TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.steel_machines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind text NOT NULL DEFAULT 'roll_former' CHECK (length(kind) BETWEEN 1 AND 80),
  capacity_per_day integer CHECK (capacity_per_day IS NULL OR capacity_per_day >= 1),
  connection_state text NOT NULL DEFAULT 'not_connected' CHECK (connection_state IN ('not_connected','connected')),
  last_seen_at timestamptz,
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT steel_machines_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT steel_machines_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT steel_machines_org_id_name_uq UNIQUE (org_id, name)
);
--> statement-breakpoint
CREATE INDEX steel_machines_org_id_idx ON public.steel_machines(org_id);
--> statement-breakpoint
CREATE INDEX steel_machines_org_id_connection_state_idx ON public.steel_machines(org_id, connection_state);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.steel_machines');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.steel_machines TO fieldline_app, fieldline_platform;
