import { parseCrontab } from 'graphile-worker';
import { describe, expect, it } from 'vitest';
import { VENDOR_EXPIRY_CRON_TASK } from '../modules/enterprise/vendorExpiryWarningData';
import { vercelCrontab, WORKER_CRONTAB } from './crontab';

describe('worker schedules', () => {
  it.each([
    ['Render', WORKER_CRONTAB],
    ['Vercel', vercelCrontab()],
  ])('parses the complete %s schedule with both funnel windows', (_host, schedule) => {
    const items = parseCrontab(schedule);
    expect(items.filter(({ task }) => task === 'permit_funnel_refresh').map(({ identifier }) => identifier))
      .toEqual(['permit_funnel_refresh', 'permit_funnel_refresh_overnight']);
    expect(items.find(({ task }) => task === VENDOR_EXPIRY_CRON_TASK)?.options.backfillPeriod)
      .toBe(2 * 24 * 60 * 60 * 1000);
  });

  it('preserves explicit options and adds backfill for the Vercel tick', () => {
    const items = parseCrontab(vercelCrontab());
    expect(items.every(({ options }) => (options.backfillPeriod ?? 0) > 0)).toBe(true);
    expect(items.find(({ task }) => task === 'outreach_tick')?.options.backfillPeriod)
      .toBe(15 * 60 * 1000);
  });
});
