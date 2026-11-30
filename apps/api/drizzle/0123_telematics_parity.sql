-- 0123: mixer-truck telematics adapter module + competitor-parity dispatch
-- features. Everything is gated on real data: no device registered/reported
-- means no telemetry rows, ever. Manual dispatcher-entered status stays the
-- source of truth until a real device reports.
--   * truck_devices: per-truck device registry (adapter kind, connector,
--     protocol, serial, status, hashed ingestion key, last-seen).
--   * truck_telemetry: canonical normalized reports (ISO 15143-3/AEMP-style
--     core fields) + raw payload retained.
--   * driver_events: speeding/harsh events ONLY from device reports.
--   * geofence_zones + load_stage_events: plant/jobsite/washout zones and
--     per-load stage timestamps (GPS-derived or manually entered, labeled).
--   * concrete_orders: discharge-limit minutes (org-entered setting) and
--     wait-time rate (contractor-entered; charges never invented).
--   * concrete_loads: drum revolutions + water-added events log.
--   * truck_service_items: hours-based maintenance reminders.
--   * dvir_inspections: mixer pre/post-trip inspections; defects gate trucks.
CREATE TABLE public.truck_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  truck_asset_id uuid NOT NULL,
  adapter_kind text NOT NULL CHECK (adapter_kind IN ('j1939_gateway','obd2_light','j1708_legacy','oem_api','aux_sensor','manual')),
  connector_type text NOT NULL CHECK (connector_type IN ('9pin_black_type1','9pin_green_type2','6pin','16pin_obd2','rp1226','oem_builtin','aux_input','none')),
  protocol text CHECK (protocol IS NULL OR length(protocol) <= 60),
  serial text CHECK (serial IS NULL OR length(serial) <= 120),
  installed_on date,
  status text NOT NULL DEFAULT 'not_installed' CHECK (status IN ('registered','not_installed','disabled')),
  api_key_hash text,
  last_seen_at timestamptz,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT truck_devices_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT truck_devices_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT truck_devices_truck_asset_id_fk FOREIGN KEY (org_id, truck_asset_id) REFERENCES public.fleet_assets(org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX truck_devices_org_id_idx ON public.truck_devices(org_id);
--> statement-breakpoint
CREATE INDEX truck_devices_org_id_truck_asset_id_idx ON public.truck_devices(org_id, truck_asset_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.truck_devices');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.truck_devices TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.truck_telemetry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  device_id uuid,
  truck_asset_id uuid NOT NULL,
  adapter_kind text NOT NULL CHECK (adapter_kind IN ('j1939_gateway','obd2_light','j1708_legacy','oem_api','aux_sensor','manual')),
  reported_at timestamptz NOT NULL,
  latitude numeric(18,6) CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  longitude numeric(18,6) CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  speed_kmh numeric(18,6) CHECK (speed_kmh IS NULL OR speed_kmh >= 0),
  engine_rpm numeric(18,6) CHECK (engine_rpm IS NULL OR engine_rpm >= 0),
  engine_hours numeric(18,6) CHECK (engine_hours IS NULL OR engine_hours >= 0),
  fuel_level_pct numeric(18,6) CHECK (fuel_level_pct IS NULL OR fuel_level_pct BETWEEN 0 AND 100),
  odometer_km numeric(18,6) CHECK (odometer_km IS NULL OR odometer_km >= 0),
  fault_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
  drum_rpm numeric(18,6) CHECK (drum_rpm IS NULL OR drum_rpm >= 0),
  drum_direction text CHECK (drum_direction IS NULL OR drum_direction IN ('mixing','discharging','stopped','unknown')),
  drum_revolutions numeric(18,6) CHECK (drum_revolutions IS NULL OR drum_revolutions >= 0),
  hydraulic_pressure numeric(18,6) CHECK (hydraulic_pressure IS NULL OR hydraulic_pressure >= 0),
  water_added_liters numeric(18,6) CHECK (water_added_liters IS NULL OR water_added_liters >= 0),
  pto_on boolean,
  ambient_temp_c numeric(18,6),
  raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT truck_telemetry_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT truck_telemetry_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT truck_telemetry_device_id_fk FOREIGN KEY (org_id, device_id) REFERENCES public.truck_devices(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT truck_telemetry_truck_asset_id_fk FOREIGN KEY (org_id, truck_asset_id) REFERENCES public.fleet_assets(org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX truck_telemetry_org_id_idx ON public.truck_telemetry(org_id);
--> statement-breakpoint
CREATE INDEX truck_telemetry_org_id_truck_asset_id_reported_at_idx ON public.truck_telemetry(org_id, truck_asset_id, reported_at);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.truck_telemetry');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.truck_telemetry TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.driver_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  device_id uuid,
  truck_asset_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('speeding','harsh_braking','harsh_acceleration','harsh_cornering','other')),
  occurred_at timestamptz NOT NULL,
  value numeric(18,6),
  raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT driver_events_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT driver_events_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT driver_events_device_id_fk FOREIGN KEY (org_id, device_id) REFERENCES public.truck_devices(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT driver_events_truck_asset_id_fk FOREIGN KEY (org_id, truck_asset_id) REFERENCES public.fleet_assets(org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX driver_events_org_id_idx ON public.driver_events(org_id);
--> statement-breakpoint
CREATE INDEX driver_events_org_id_truck_asset_id_occurred_at_idx ON public.driver_events(org_id, truck_asset_id, occurred_at);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.driver_events');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.driver_events TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.geofence_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('plant','jobsite','washout')),
  center_latitude numeric(18,6) NOT NULL CHECK (center_latitude BETWEEN -90 AND 90),
  center_longitude numeric(18,6) NOT NULL CHECK (center_longitude BETWEEN -180 AND 180),
  radius_meters integer NOT NULL CHECK (radius_meters BETWEEN 10 AND 100000),
  plant_id uuid,
  job_id uuid,
  active boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT geofence_zones_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT geofence_zones_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT geofence_zones_plant_id_fk FOREIGN KEY (org_id, plant_id) REFERENCES public.concrete_plants(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT geofence_zones_job_id_fk FOREIGN KEY (org_id, job_id) REFERENCES public.jobs(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX geofence_zones_org_id_idx ON public.geofence_zones(org_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.geofence_zones');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.geofence_zones TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.load_stage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  load_id uuid NOT NULL,
  stage text NOT NULL CHECK (stage IN ('loading','travel','arrival','wait','pour','washout','departure')),
  occurred_at timestamptz NOT NULL,
  source text NOT NULL CHECK (source IN ('gps','manual','device')),
  zone_id uuid,
  latitude numeric(18,6) CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  longitude numeric(18,6) CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  note text CHECK (note IS NULL OR length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT load_stage_events_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT load_stage_events_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT load_stage_events_load_id_fk FOREIGN KEY (org_id, load_id) REFERENCES public.concrete_loads(org_id, id) ON DELETE CASCADE,
  CONSTRAINT load_stage_events_zone_id_fk FOREIGN KEY (org_id, zone_id) REFERENCES public.geofence_zones(org_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX load_stage_events_org_id_idx ON public.load_stage_events(org_id);
--> statement-breakpoint
CREATE INDEX load_stage_events_org_id_load_id_occurred_at_idx ON public.load_stage_events(org_id, load_id, occurred_at);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.load_stage_events');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.load_stage_events TO fieldline_app, fieldline_platform;
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD COLUMN discharge_limit_minutes integer CHECK (discharge_limit_minutes IS NULL OR discharge_limit_minutes BETWEEN 1 AND 1440);
--> statement-breakpoint
ALTER TABLE public.concrete_orders ADD COLUMN wait_rate_minor_per_hour bigint CHECK (wait_rate_minor_per_hour IS NULL OR wait_rate_minor_per_hour >= 0);
--> statement-breakpoint
ALTER TABLE public.concrete_loads ADD COLUMN drum_revolutions numeric(18,6) CHECK (drum_revolutions IS NULL OR drum_revolutions >= 0);
--> statement-breakpoint
ALTER TABLE public.concrete_loads ADD COLUMN water_added_events jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE public.concrete_truck_profiles ADD COLUMN entered_engine_hours numeric(18,6) CHECK (entered_engine_hours IS NULL OR entered_engine_hours >= 0);
--> statement-breakpoint
ALTER TABLE public.concrete_truck_profiles ADD COLUMN entered_drum_hours numeric(18,6) CHECK (entered_drum_hours IS NULL OR entered_drum_hours >= 0);
--> statement-breakpoint
CREATE TABLE public.truck_service_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  truck_asset_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  basis text NOT NULL DEFAULT 'engine_hours' CHECK (basis IN ('engine_hours','drum_hours')),
  interval_hours numeric(18,6) NOT NULL CHECK (interval_hours > 0),
  last_done_hours numeric(18,6) CHECK (last_done_hours IS NULL OR last_done_hours >= 0),
  last_done_at timestamptz,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT truck_service_items_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT truck_service_items_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT truck_service_items_truck_asset_id_fk FOREIGN KEY (org_id, truck_asset_id) REFERENCES public.fleet_assets(org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX truck_service_items_org_id_idx ON public.truck_service_items(org_id);
--> statement-breakpoint
CREATE INDEX truck_service_items_org_id_truck_asset_id_idx ON public.truck_service_items(org_id, truck_asset_id);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.truck_service_items');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.truck_service_items TO fieldline_app, fieldline_platform;
--> statement-breakpoint
CREATE TABLE public.dvir_inspections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  truck_asset_id uuid NOT NULL,
  inspection_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pre_trip','post_trip')),
  inspector_name text CHECK (inspector_name IS NULL OR length(inspector_name) <= 120),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  defects_found boolean NOT NULL DEFAULT false,
  cleared_at timestamptz,
  cleared_by_user_id uuid,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dvir_inspections_org_id_id_uq UNIQUE (org_id, id),
  CONSTRAINT dvir_inspections_org_fk FOREIGN KEY (org_id) REFERENCES public.organizations(id) ON DELETE RESTRICT,
  CONSTRAINT dvir_inspections_truck_asset_id_fk FOREIGN KEY (org_id, truck_asset_id) REFERENCES public.fleet_assets(org_id, id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX dvir_inspections_org_id_idx ON public.dvir_inspections(org_id);
--> statement-breakpoint
CREATE INDEX dvir_inspections_org_id_truck_asset_id_inspection_date_idx ON public.dvir_inspections(org_id, truck_asset_id, inspection_date);
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.dvir_inspections');
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.dvir_inspections TO fieldline_app, fieldline_platform;
