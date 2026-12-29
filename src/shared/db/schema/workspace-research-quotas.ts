import { integer, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { appSchema } from './schema';
import { tenants } from './tenants';

export const workspaceResearchQuotas = appSchema.table('workspace_research_quotas', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id, { onDelete: 'cascade' }),
  version: integer('version').notNull().default(0),
  maxRequests: integer('max_requests').notNull().default(60),
  maxBytes: integer('max_bytes').notNull().default(32000000),
  maxStoredFiles: integer('max_stored_files').notNull().default(100),
  maxStoredBytes: integer('max_stored_bytes').notNull().default(2000000),
  maxOriginalFiles: integer('max_original_files').notNull().default(20),
  maxOriginalBytes: integer('max_original_bytes').notNull().default(64000000),
  windowDay: varchar('window_day', { length: 10 }).notNull(),
  usedRequests: integer('used_requests').notNull().default(0),
  usedBytes: integer('used_bytes').notNull().default(0),
  changedAt: timestamp('changed_at', { withTimezone: true }).defaultNow().notNull(),
});
export const workspaceResearchQuotaEvents = appSchema.table('workspace_research_quota_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  version: integer('version').notNull(),
  actor: text('actor').notNull(),
  reason: text('reason').notNull(),
  previous: jsonb('previous').notNull(),
  next: jsonb('next').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [uniqueIndex('workspace_research_quota_events_version_idx').on(table.tenantId, table.version)]);
