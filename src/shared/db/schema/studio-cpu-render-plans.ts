import { jsonb, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

import { productContracts } from './product-contracts';
import { appSchema } from './schema';
import { sharedJobs } from './shared-jobs';

export const studioCpuRenderPlans = appSchema.table('studio_cpu_render_plans', {
  jobId: uuid('job_id').primaryKey().references(() => sharedJobs.id, { onDelete: 'restrict' }),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  planSha256: varchar('plan_sha256', { length: 64 }).notNull(),
  plan: jsonb('plan').$type<Record<string, unknown>>().notNull(),
  result: jsonb('result').$type<Record<string, unknown> | null>(),
  exportState: jsonb('export_state').$type<Record<string, unknown> | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});
