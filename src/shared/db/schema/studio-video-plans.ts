import { jsonb, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

import { productContracts } from './product-contracts';
import { appSchema } from './schema';
import { sharedJobs } from './shared-jobs';

export const studioVideoPlans = appSchema.table('studio_video_plans', {
  jobId: uuid('job_id').primaryKey().references(() => sharedJobs.id, { onDelete: 'restrict' }),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  planSha256: varchar('plan_sha256', { length: 64 }).notNull(),
  plan: jsonb('plan').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
