ALTER TABLE enterprise_suite.takeoff_raster_sources
  ADD COLUMN cad_width_points integer CHECK (cad_width_points > 0),
  ADD COLUMN cad_height_points integer CHECK (cad_height_points > 0),
  ADD COLUMN cad_units varchar(30);
--> statement-breakpoint
ALTER TABLE enterprise_suite.takeoff_raster_sources
  ADD CONSTRAINT takeoff_plan_source_media_type_check
    CHECK (media_type IN ('image/png', 'image/jpeg', 'application/dxf', 'image/vnd.dwg')),
  ADD CONSTRAINT takeoff_plan_source_dimensions_check CHECK (
    state <> 'ready'
    OR (media_type IN ('image/png', 'image/jpeg') AND width_pixels IS NOT NULL AND height_pixels IS NOT NULL)
    OR (media_type IN ('application/dxf', 'image/vnd.dwg') AND cad_width_points IS NOT NULL AND cad_height_points IS NOT NULL)
  ),
  DROP CONSTRAINT takeoff_raster_sources_media_type_check,
  DROP CONSTRAINT takeoff_raster_sources_check1;
--> statement-breakpoint
GRANT UPDATE (cad_width_points, cad_height_points, cad_units) ON enterprise_suite.takeoff_raster_sources TO fieldline_platform;
