import { sql } from 'drizzle-orm';
import { index, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { appSchema } from './schema';
import { sharedJobs } from './shared-jobs';

// Survives deletion of a user-owned task plan until the provider confirms
// permanent revocation. Scrub the copied plan after confirmation.
export const workspaceSandboxRecoveries = appSchema.table('workspace_sandbox_recoveries', {
  jobId: uuid('job_id').primaryKey().references(() => sharedJobs.id, { onDelete: 'restrict' }),
  leaseToken: uuid('lease_token').notNull(),
  provider: varchar('provider', { length: 128 }).notNull(),
  providerVersion: varchar('provider_version', { length: 128 }).notNull(),
  planSha256: varchar('plan_sha256', { length: 64 }).notNull(),
  activeUserId: text('active_user_id'),
  // Preview access is scoped to the same leased job and scrubbed on revocation.
  preview: jsonb('preview').$type<Record<string, unknown> | null>(),
  nativeAllocation: jsonb('native_allocation').$type<Record<string, unknown> | null>(),
  plan: jsonb('plan').$type<Record<string, unknown> | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  attemptedAt: timestamp('attempted_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('workspace_sandbox_recovery_active_user_idx').on(table.activeUserId),
  index('workspace_sandbox_recovery_pending_idx')
    .on(table.provider, table.providerVersion, table.attemptedAt)
    .where(sql`${table.revokedAt} IS NULL`),
]);
