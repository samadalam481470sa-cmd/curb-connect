// Concrete live operations (0140): per-user read state for attention flags.
// Flags themselves are derived from stored dispatch/telematics/quality
// records at read time; only the "this user has seen this flag" fact is
// stored here, keyed by the deterministic flag key.
import { text, uuid } from 'drizzle-orm/pg-core';
import { tsColumn } from './_columns';
import { tenantTable } from './_tenant';

export const concreteAttentionReads = tenantTable(
  'concrete_attention_reads',
  {
    userId: uuid('user_id').notNull(),
    /** Deterministic flag key, e.g. "water:<loadId>" or "oos:<measurementId>". */
    flagKey: text('flag_key').notNull(),
    readAt: tsColumn('read_at').notNull(),
  },
  (t, h) => [h.uniq('orgId', 'userId', 'flagKey'), h.idx('orgId', 'userId')],
);
