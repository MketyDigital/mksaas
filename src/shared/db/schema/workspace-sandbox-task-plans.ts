import { jsonb, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

import { users } from './auth';
import { appSchema } from './schema';
import { sharedJobs } from './shared-jobs';

export const workspaceSandboxTaskPlans = appSchema.table('workspace_sandbox_task_plans', {
  jobId: uuid('job_id').primaryKey().references(() => sharedJobs.id, { onDelete: 'restrict' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  planSha256: varchar('plan_sha256', { length: 64 }).notNull(),
  plan: jsonb('plan').$type<Record<string, unknown>>().notNull(),
  result: jsonb('result').$type<Record<string, unknown> | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});
