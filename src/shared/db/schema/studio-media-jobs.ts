import { jsonb, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

import { productContracts } from './product-contracts';
import { appSchema } from './schema';
import { sharedJobs } from './shared-jobs';

export const studioMediaJobs = appSchema.table('studio_media_jobs', {
  jobId: uuid('job_id').primaryKey().references(() => sharedJobs.id, { onDelete: 'restrict' }),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  kind: varchar('kind', { length: 40 }).notNull(),
  planSha256: varchar('plan_sha256', { length: 64 }).notNull(),
  plan: jsonb('plan').$type<Record<string, unknown>>().notNull(),
  result: jsonb('result').$type<Record<string, unknown> | null>(),
  cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
