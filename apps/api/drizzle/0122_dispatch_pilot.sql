-- 0122: dispatcher-approved ready-mix dispatch pilot (one plant), built on
-- top of 0097 concrete dispatch. Additive only: new tables + nullable
-- columns; existing orders/loads keep working unchanged.
--   * concrete_plants: the one pilot plant's dispatcher-entered settings
--     (loading minutes per load, current plant delay minutes).
--   * concrete_plant_mixes: per-mix availability at the plant.
--   * concrete_truck_profiles: dispatch fields per fleet truck (capacity,
--     home plant, availability status, available-from, dispatcher-entered
--     location label and empty-travel estimate — NO GPS, nothing faked).
--   * concrete_orders gains: plant link, real window timestamps, required
--     spacing between loads of the same pour, dispatcher-entered travel
--     estimate, recorded delay minutes, sample-data flag.
--   * concrete_loads gains: requested arrival timestamp, recorded delay
--     minutes, assignment stamp (who/when), sample-data flag.
--   * concrete_assignments: append-only assignment/override log.
CREATE TABLE public.concrete_plants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  loading_minutes_per_load integer CHECK (loading_minutes_per_load IS NULL OR loading_minutes_per_load BETWEEN 0 AND 1440),
  plant_delay_minutes integer NOT NULL DEFAULT 0 CHECK (plant_delay_minutes BETWEEN 0 AND 10080),
  active boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT concrete_plants_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT concrete_plants_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT concrete_plants_org_id_name_uq UNIQUE (org_id, name)
);
--> statement-breakpoint
CREATE INDEX concrete_plants_org_id_idx ON public.concrete_plants(org_id);
--> statement-breakpoint
CREATE INDEX concrete_plants_org_id_active_idx ON public.concrete_plants(org_id, active);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.concrete_plants');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.concrete_plants TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.concrete_plant_mixes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  plant_id uuid NOT NULL,
  mix_design_id uuid NOT NULL,
  available boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT concrete_plant_mixes_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT concrete_plant_mixes_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT concrete_plant_mixes_plant_id_fk FOREIGN KEY (org_id, plant_id) REFERENCES public.concrete_plants(org_id, id) ON DELETE CASCADE,
  CONSTRAINT concrete_plant_mixes_mix_design_id_fk FOREIGN KEY (org_id, mix_design_id) REFERENCES public.concrete_mix_designs(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT concrete_plant_mixes_org_id_plant_id_mix_design_id_uq UNIQUE (org_id, plant_id, mix_design_id)
);
--> statement-breakpoint
CREATE INDEX concrete_plant_mixes_org_id_idx ON public.concrete_plant_mixes(org_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.concrete_plant_mixes');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.concrete_plant_mixes TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.concrete_truck_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  truck_asset_id uuid NOT NULL,
  capacity_yards numeric(18,6) CHECK (capacity_yards IS NULL OR capacity_yards > 0),
  home_plant_id uuid,
  dispatch_status text NOT NULL DEFAULT 'available' CHECK (dispatch_status IN ('available','unavailable','out_of_service')),
  available_from timestamptz,
  location_label text CHECK (location_label IS NULL OR length(location_label) <= 200),
  empty_travel_minutes integer CHECK (empty_travel_minutes IS NULL OR empty_travel_minutes BETWEEN 0 AND 1440),
  driver_name text CHECK (driver_name IS NULL OR length(driver_name) <= 120),
  is_sample boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT concrete_truck_profiles_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT concrete_truck_profiles_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT concrete_truck_profiles_truck_asset_id_fk FOREIGN KEY (org_id, truck_asset_id) REFERENCES public.fleet_assets(org_id, id) ON DELETE CASCADE,
  CONSTRAINT concrete_truck_profiles_home_plant_id_fk FOREIGN KEY (org_id, home_plant_id) REFERENCES public.concrete_plants(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT concrete_truck_profiles_org_id_truck_asset_id_uq UNIQUE (org_id, truck_asset_id)
);
--> statement-breakpoint
CREATE INDEX concrete_truck_profiles_org_id_idx ON public.concrete_truck_profiles(org_id);
--> statement-breakpoint
CREATE INDEX concrete_truck_profiles_org_id_dispatch_status_idx ON public.concrete_truck_profiles(org_id, dispatch_status);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.concrete_truck_profiles');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.concrete_truck_profiles TO fieldline_app, fieldline_platform;
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD COLUMN plant_id uuid;
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD COLUMN window_start_at timestamptz;
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD COLUMN window_end_at timestamptz;
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD COLUMN spacing_minutes integer CHECK (spacing_minutes IS NULL OR spacing_minutes BETWEEN 0 AND 1440);
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD COLUMN travel_minutes integer CHECK (travel_minutes IS NULL OR travel_minutes BETWEEN 0 AND 1440);
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD COLUMN delay_minutes integer NOT NULL DEFAULT 0 CHECK (delay_minutes BETWEEN 0 AND 10080);
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD COLUMN is_sample boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD CONSTRAINT concrete_orders_plant_id_fk FOREIGN KEY (org_id, plant_id) REFERENCES public.concrete_plants(org_id, id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX concrete_orders_org_id_plant_id_idx ON public.concrete_orders(org_id, plant_id);
--> statement-breakpoint
ALTER TABLE public.concrete_loads ADD COLUMN requested_arrival_at timestamptz;
--> statement-breakpoint
ALTER TABLE public.concrete_loads ADD COLUMN delay_minutes integer NOT NULL DEFAULT 0 CHECK (delay_minutes BETWEEN 0 AND 10080);
--> statement-breakpoint
ALTER TABLE public.concrete_loads ADD COLUMN assigned_at timestamptz;
--> statement-breakpoint
ALTER TABLE public.concrete_loads ADD COLUMN assigned_by_user_id uuid;
--> statement-breakpoint
ALTER TABLE public.concrete_loads ADD COLUMN is_sample boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE INDEX concrete_loads_org_id_truck_asset_id_status_idx ON public.concrete_loads(org_id, truck_asset_id, status);
--> statement-breakpoint
CREATE TABLE public.concrete_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  load_id uuid NOT NULL,
  truck_asset_id uuid,
  previous_truck_asset_id uuid,
  action text NOT NULL CHECK (action IN ('assign','reassign','unassign','override')),
  reason text CHECK (reason IS NULL OR length(reason) <= 1000),
  actor_user_id uuid,
  projected_arrival_at timestamptz,
  projected_lateness_minutes integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT concrete_assignments_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT concrete_assignments_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT concrete_assignments_load_id_fk FOREIGN KEY (org_id, load_id) REFERENCES public.concrete_loads(org_id, id) ON DELETE CASCADE,
  CONSTRAINT concrete_assignments_truck_asset_id_fk FOREIGN KEY (org_id, truck_asset_id) REFERENCES public.fleet_assets(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT concrete_assignments_previous_truck_asset_id_fk FOREIGN KEY (org_id, previous_truck_asset_id) REFERENCES public.fleet_assets(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX concrete_assignments_org_id_idx ON public.concrete_assignments(org_id);
--> statement-breakpoint
CREATE INDEX concrete_assignments_org_id_load_id_idx ON public.concrete_assignments(org_id, load_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.concrete_assignments');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.concrete_assignments TO fieldline_app, fieldline_platform;
