-- 0114: plan takeoff (Plan-to-Bid) — measure directly on a PDF plan sheet.
--   * plan_takeoff_projects: one uploaded plan PDF per project; bytes live in
--     object storage (storage_key), never in Postgres.
--   * plan_takeoff_sheets: the PDF's pages, each with its own scale
--     calibration (real feet per PDF point) set from two picked points on a
--     known dimension or from a stated architectural scale. NULL scale means
--     uncalibrated — no area/length quantities are produced for the sheet.
--   * plan_takeoff_measurements: areas (polygons), lengths (polylines) and
--     counts (marker sets) drawn on a sheet, with provenance (sheet, scale
--     snapshot, method, who measured). AI proposals sit in status 'proposed'
--     and never count until a person accepts them.
--   * plan_takeoff_assemblies: contractor-entered material assemblies
--     (per-unit quantities + waste %; prices contractor-entered or NULL —
--     "Price missing", never invented).
-- Coordinates are PDF points (1/72 inch) in the page's natural orientation.
CREATE TABLE public.plan_takeoff_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  file_name text CHECK (file_name IS NULL OR length(file_name) <= 200),
  storage_key text NOT NULL CHECK (length(storage_key) BETWEEN 1 AND 500),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  sha256_hex text NOT NULL CHECK (length(sha256_hex) = 64),
  sheet_count integer NOT NULL DEFAULT 0 CHECK (sheet_count >= 0),
  created_by_user_id uuid,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_takeoff_projects_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT plan_takeoff_projects_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX plan_takeoff_projects_org_id_idx ON public.plan_takeoff_projects(org_id);
--> statement-breakpoint
CREATE INDEX plan_takeoff_projects_org_id_created_at_idx ON public.plan_takeoff_projects(org_id, created_at);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.plan_takeoff_projects');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.plan_takeoff_projects TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.plan_takeoff_sheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  page_number integer NOT NULL CHECK (page_number >= 1),
  page_label text NOT NULL CHECK (length(page_label) BETWEEN 1 AND 120),
  width_points double precision NOT NULL CHECK (width_points > 0),
  height_points double precision NOT NULL CHECK (height_points > 0),
  rotation integer NOT NULL DEFAULT 0 CHECK (rotation IN (0, 90, 180, 270)),
  units_per_point double precision CHECK (units_per_point IS NULL OR units_per_point > 0),
  scale_method text CHECK (scale_method IS NULL OR scale_method IN ('two_point', 'stated')),
  scale_label text CHECK (scale_label IS NULL OR length(scale_label) <= 200),
  calibration jsonb,
  calibrated_by_user_id uuid,
  calibrated_at timestamptz,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_takeoff_sheets_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT plan_takeoff_sheets_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT plan_takeoff_sheets_org_id_project_id_page_number_uq UNIQUE (org_id, project_id, page_number),
  CONSTRAINT plan_takeoff_sheets_project_id_fk FOREIGN KEY (org_id, project_id) REFERENCES public.plan_takeoff_projects(org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX plan_takeoff_sheets_org_id_idx ON public.plan_takeoff_sheets(org_id);
--> statement-breakpoint
CREATE INDEX plan_takeoff_sheets_org_id_project_id_idx ON public.plan_takeoff_sheets(org_id, project_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.plan_takeoff_sheets');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.plan_takeoff_sheets TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.plan_takeoff_assemblies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  trade text NOT NULL CHECK (trade IN ('sitework','excavation','foundations','underground_plumbing','rebar_vapor','structural_steel','framing','roofing','envelope','electrical','plumbing','hvac','interior_finishes','exterior_finishes')),
  unit text NOT NULL CHECK (length(unit) BETWEEN 1 AND 24),
  lines jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_takeoff_assemblies_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT plan_takeoff_assemblies_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT plan_takeoff_assemblies_org_id_name_uq UNIQUE (org_id, name)
);
--> statement-breakpoint
CREATE INDEX plan_takeoff_assemblies_org_id_idx ON public.plan_takeoff_assemblies(org_id);
--> statement-breakpoint
CREATE INDEX plan_takeoff_assemblies_org_id_trade_idx ON public.plan_takeoff_assemblies(org_id, trade);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.plan_takeoff_assemblies');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.plan_takeoff_assemblies TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.plan_takeoff_measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  sheet_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('area', 'length', 'count')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'proposed')),
  method text NOT NULL DEFAULT 'manual' CHECK (method IN ('manual', 'agent', 'agent-accepted')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 160),
  trade text CHECK (trade IS NULL OR trade IN ('sitework','excavation','foundations','underground_plumbing','rebar_vapor','structural_steel','framing','roofing','envelope','electrical','plumbing','hvac','interior_finishes','exterior_finishes')),
  points jsonb NOT NULL DEFAULT '[]'::jsonb,
  quantity double precision CHECK (quantity IS NULL OR quantity > 0),
  unit text NOT NULL CHECK (length(unit) BETWEEN 1 AND 24),
  scale_units_per_point double precision CHECK (scale_units_per_point IS NULL OR scale_units_per_point > 0),
  scale_method text CHECK (scale_method IS NULL OR scale_method IN ('two_point', 'stated')),
  assembly_id uuid,
  linked_line_key text CHECK (linked_line_key IS NULL OR length(linked_line_key) BETWEEN 1 AND 120),
  linked_line_label text CHECK (linked_line_label IS NULL OR length(linked_line_label) BETWEEN 1 AND 160),
  created_by_user_id uuid,
  accepted_by_user_id uuid,
  accepted_at timestamptz,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_takeoff_measurements_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT plan_takeoff_measurements_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT plan_takeoff_measurements_project_id_fk FOREIGN KEY (org_id, project_id) REFERENCES public.plan_takeoff_projects(org_id, id) ON DELETE CASCADE,
  CONSTRAINT plan_takeoff_measurements_sheet_id_fk FOREIGN KEY (org_id, sheet_id) REFERENCES public.plan_takeoff_sheets(org_id, id) ON DELETE CASCADE,
  CONSTRAINT plan_takeoff_measurements_assembly_id_fk FOREIGN KEY (org_id, assembly_id) REFERENCES public.plan_takeoff_assemblies(org_id, id) ON DELETE SET NULL (assembly_id)
);
--> statement-breakpoint
CREATE INDEX plan_takeoff_measurements_org_id_idx ON public.plan_takeoff_measurements(org_id);
--> statement-breakpoint
CREATE INDEX plan_takeoff_measurements_org_id_project_id_sheet_id_idx ON public.plan_takeoff_measurements(org_id, project_id, sheet_id);
--> statement-breakpoint
CREATE INDEX plan_takeoff_measurements_org_id_status_idx ON public.plan_takeoff_measurements(org_id, status);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.plan_takeoff_measurements');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.plan_takeoff_measurements TO fieldline_app, fieldline_platform;
