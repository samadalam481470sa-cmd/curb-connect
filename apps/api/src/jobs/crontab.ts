import { OUTREACH_CRONTAB } from './outreach';
import { PERMIT_SOURCES_CRONTAB } from './permitSources';
import { PORTAL_CAPTURE_CRONTAB } from './portalCapture';
import { VENDOR_EXPIRY_CRONTAB } from '../modules/enterprise/vendorExpiryWarningData';
import { GOV_OPPORTUNITIES_CRONTAB } from './govOpportunities';
import { FUNNEL_CRONTAB } from '../modules/permitLeads/funnel/cadence';
import { PERMIT_WATCH_CRONTAB } from './permitWatch';

export const WORKER_CRONTAB = [
  OUTREACH_CRONTAB,
  PERMIT_WATCH_CRONTAB,
  PERMIT_SOURCES_CRONTAB,
  GOV_OPPORTUNITIES_CRONTAB,
  FUNNEL_CRONTAB,
  PORTAL_CAPTURE_CRONTAB,
  VENDOR_EXPIRY_CRONTAB,
].join('\n');

const FILL: Record<string, string> = { outreach_tick: '15m', permit_watch_all_day: '2h' };

/** The shared worker schedule, with a backfill window on every Vercel line. */
export function vercelCrontab(): string {
  return WORKER_CRONTAB.split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      if (line.includes('fill=')) return line;
      const task = line.split(/\s+/)[5] ?? '';
      const fill = `fill=${FILL[task] ?? '1d'}`;
      return line.includes('?') ? `${line}&${fill}` : `${line} ?${fill}`;
    })
    .join('\n');
}
