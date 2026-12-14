import { VendorExpiryWarningLeadDays } from '@fieldline/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Tx } from '../../db/runtime';
import { enterpriseSettings } from '../../db/schema/enterprise';
import { vendorExpiryWarningPolicies as policies } from '../../db/schema/enterpriseVendorExpiry';
import { enterpriseVendorQualificationDecisions as decisions } from '../../db/schema/enterpriseVendorQualification';
import { organizations } from '../../db/schema/orgs';
import { enqueue } from '../../jobs/outbox';

export const VENDOR_EXPIRY_CRON_TASK = 'vendor_expiry_warnings_reconcile';
export const VENDOR_EXPIRY_CRONTAB = `15 0 * * * ${VENDOR_EXPIRY_CRON_TASK} ?fill=2d`;

export function lockVendorExpiryPolicy(tx: Tx, orgId: string) {
  return tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'vendor-expiry-policy:' + orgId}, 0))`,
  );
}

export function expiryPolicyHistory(tx: Tx, orgId: string) {
  return tx
    .select()
    .from(policies)
    .where(eq(policies.orgId, orgId))
    .orderBy(desc(policies.revision));
}

export async function vendorExpiryWarningsEnabled(tx: Tx, orgId: string) {
  const [current] = await expiryPolicyHistory(tx, orgId).limit(1);
  return current?.enabled ?? true;
}

export function expiryWarningOrganizations(tx: Tx) {
  return tx
    .select({ orgId: organizations.id })
    .from(organizations)
    .innerJoin(
      enterpriseSettings,
      and(eq(enterpriseSettings.orgId, organizations.id), eq(enterpriseSettings.enabled, true)),
    )
    .where(eq(organizations.status, 'active'));
}

export function currentVendorDecision(tx: Tx, orgId: string, vendorId: string) {
  return tx
    .select()
    .from(decisions)
    .where(and(eq(decisions.orgId, orgId), eq(decisions.vendorId, vendorId)))
    .orderBy(desc(decisions.revision))
    .limit(1);
}

export async function scheduleVendorExpiryWarnings(tx: Tx, orgId: string, vendorId?: string) {
  await lockVendorExpiryPolicy(tx, orgId);
  if (!(await vendorExpiryWarningsEnabled(tx, orgId))) return 0;
  const leadTimes = sql.join(
    VendorExpiryWarningLeadDays.map((days) => sql`(${days}::integer)`),
    sql`, `,
  );
  // Use the local expiration date and local delivery hour, including across daylight-saving changes.
  const sourceDate = sql`((credential."expiresOn" - lead.days) + time '09:00') at time zone tz.name`;
  const scheduled = await tx.execute<{ id: string; scheduled_at: string }>(sql`
    with current_decisions as (
      select distinct on (vendor_id) *
      from enterprise_suite.vendor_qualification_decisions
      where org_id = ${orgId} ${vendorId ? sql`and vendor_id = ${vendorId}` : sql``}
      order by vendor_id, revision desc
    ),
    latest_profiles as (
      select distinct on (vendor_id) id, vendor_id
      from enterprise_suite.vendor_onboarding_profile_revisions
      where org_id = ${orgId} ${vendorId ? sql`and vendor_id = ${vendorId}` : sql``}
      order by vendor_id, revision desc
    )
    insert into enterprise_suite.vendor_credential_expiry_warnings
      (org_id, vendor_id, qualification_decision_id, credential_id, lead_days, expires_on, scheduled_at)
    select d.org_id, d.vendor_id, d.id, credential."credentialId", lead.days, credential."expiresOn", ${sourceDate}
    from current_decisions d
    join latest_profiles profile on profile.id = d.qualification_revision_id and profile.vendor_id = d.vendor_id
    join public.organizations o on o.id = d.org_id and o.status = 'active'
    join enterprise_suite.settings settings on settings.org_id = d.org_id and settings.enabled
    cross join lateral (select coalesce((select name from pg_catalog.pg_timezone_names where name = o.timezone), 'UTC') as name) tz
    cross join lateral jsonb_to_recordset(d.reviewed_credentials) as credential("credentialId" uuid, "expiresOn" date)
    cross join (values ${leadTimes}) as lead(days)
    where d.decision = 'approved' and not exists (select 1 from enterprise_suite.vendor_archives archived where archived.org_id = d.org_id and archived.vendor_id = d.vendor_id) and credential."expiresOn" is not null and (${sourceDate}) > now()
    on conflict (org_id, vendor_id, credential_id, lead_days) do nothing
    returning id, scheduled_at::text
  `);
  for (const row of scheduled) {
    await enqueue(tx, {
      orgId,
      task: 'vendor.expiry_warning_due',
      aggregateType: 'vendor_credential_expiry_warning',
      aggregateId: row.id,
      payload: { warningId: row.id },
      runAt: new Date(row.scheduled_at),
      jobKey: 'vendor.expiry_warning_due:' + row.id,
    });
  }
  return scheduled.length;
}
