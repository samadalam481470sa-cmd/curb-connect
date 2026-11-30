-- 0124: concrete quality measurements. Fresh-concrete field tests per load
-- (temperature ASTM C1064, slump ASTM C143, air content ASTM C231/C173, unit
-- weight ASTM C138, sampling ASTM C172, cylinders ASTM C31/C39). Values are
-- contractor-entered test results today; sensor-sourced values arrive later
-- through telematics ingestion. Every value carries a source label
-- (entered_test | sensor | estimate) — estimates are never mixed with
-- measured values, and no value is ever invented. Spec ranges are
-- contractor-entered on the mix design; no range entered means "no spec
-- entered", never a default pass.
ALTER TABLE public.concrete_mix_designs
  ADD COLUMN IF NOT EXISTS target_slump_in numeric(18,6) CHECK (target_slump_in IS NULL OR target_slump_in >= 0),
  ADD COLUMN IF NOT EXISTS slump_tolerance_in numeric(18,6) CHECK (slump_tolerance_in IS NULL OR slump_tolerance_in >= 0),
  ADD COLUMN IF NOT EXISTS air_min_pct numeric(18,6) CHECK (air_min_pct IS NULL OR air_min_pct BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS air_max_pct numeric(18,6) CHECK (air_max_pct IS NULL OR air_max_pct BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS temp_min_f numeric(18,6),
  ADD COLUMN IF NOT EXISTS temp_max_f numeric(18,6),
  ADD COLUMN IF NOT EXISTS unit_weight_target_lb_ft3 numeric(18,6) CHECK (unit_weight_target_lb_ft3 IS NULL OR unit_weight_target_lb_ft3 > 0),
  ADD COLUMN IF NOT EXISTS unit_weight_tolerance_lb_ft3 numeric(18,6) CHECK (unit_weight_tolerance_lb_ft3 IS NULL OR unit_weight_tolerance_lb_ft3 >= 0);
--> statement-breakpoint
CREATE TABLE public.concrete_quality_measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  load_id uuid NOT NULL,
  measured_at timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'entered_test' CHECK (source IN ('entered_test','sensor','estimate')),
  test_method text CHECK (test_method IS NULL OR test_method IN ('ASTM C1064','ASTM C143','ASTM C231','ASTM C173','ASTM C138','ASTM C172','sensor','other')),
  tester_name text CHECK (tester_name IS NULL OR length(tester_name) <= 120),
  concrete_temp_f numeric(18,6),
  slump_in numeric(18,6) CHECK (slump_in IS NULL OR slump_in >= 0),
  air_content_pct numeric(18,6) CHECK (air_content_pct IS NULL OR air_content_pct BETWEEN 0 AND 100),
  unit_weight_lb_ft3 numeric(18,6) CHECK (unit_weight_lb_ft3 IS NULL OR unit_weight_lb_ft3 > 0),
  water_added_gal numeric(18,6) CHECK (water_added_gal IS NULL OR water_added_gal >= 0),
  water_added_location text CHECK (water_added_location IS NULL OR water_added_location IN ('plant','site')),
  ambient_temp_f numeric(18,6),
  ambient_humidity_pct numeric(18,6) CHECK (ambient_humidity_pct IS NULL OR ambient_humidity_pct BETWEEN 0 AND 100),
  drum_revolutions numeric(18,6) CHECK (drum_revolutions IS NULL OR drum_revolutions >= 0),
  note text CHECK (note IS NULL OR length(note) <= 500),
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT concrete_quality_measurements_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT concrete_quality_measurements_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT concrete_quality_measurements_load_id_fk FOREIGN KEY (org_id, load_id) REFERENCES public.concrete_loads(org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX concrete_quality_measurements_org_id_idx ON public.concrete_quality_measurements(org_id);
--> statement-breakpoint
CREATE INDEX concrete_quality_measurements_org_id_load_id_idx ON public.concrete_quality_measurements(org_id, load_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.concrete_quality_measurements');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.concrete_quality_measurements TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.concrete_cylinder_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  measurement_id uuid,
  load_id uuid NOT NULL,
  age_days integer NOT NULL CHECK (age_days BETWEEN 1 AND 365),
  strength_psi integer NOT NULL CHECK (strength_psi >= 0),
  lab_name text CHECK (lab_name IS NULL OR length(lab_name) <= 120),
  reported_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT concrete_cylinder_results_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT concrete_cylinder_results_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT concrete_cylinder_results_load_id_fk FOREIGN KEY (org_id, load_id) REFERENCES public.concrete_loads(org_id, id) ON DELETE CASCADE,
  CONSTRAINT concrete_cylinder_results_measurement_id_fk FOREIGN KEY (org_id, measurement_id) REFERENCES public.concrete_quality_measurements(org_id, id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX concrete_cylinder_results_org_id_idx ON public.concrete_cylinder_results(org_id);
--> statement-breakpoint
CREATE INDEX concrete_cylinder_results_org_id_load_id_idx ON public.concrete_cylinder_results(org_id, load_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.concrete_cylinder_results');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.concrete_cylinder_results TO fieldline_app, fieldline_platform;
