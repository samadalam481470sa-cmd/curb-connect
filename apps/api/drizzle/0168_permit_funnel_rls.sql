-- 0168: tenant RLS for the permit funnel tables.
-- 0035 created permit_funnel_stages and permit_funnel_calls with org_id but never enabled row-level
-- security, so the restricted runtime role could read and write another company's funnel rows if a
-- query ever missed its org filter. Every caller already runs inside tenantTx, so the standard
-- tenant policy (0002_rls_triggers.sql) changes nothing for correct queries.
-- The schema test "enables and forces RLS on every table with org_id" has failed in CI since then.
SELECT fieldline_enable_tenant_rls('public.permit_funnel_stages');
--> statement-breakpoint
SELECT fieldline_enable_tenant_rls('public.permit_funnel_calls');
