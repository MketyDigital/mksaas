import { bigint, boolean, integer, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { appSchema } from './schema';

// Deliberately independent of customer plan/balance tables. Historical Ops
// evidence remains retained when a tenant is removed. Service verifies tenant.
export const sharedRuntimeControls = appSchema.table('shared_runtime_controls', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  product: varchar('product', { length: 32 }).$type<'ai-workspace' | 'studio'>().notNull(),
  version: integer('version').notNull(),
  paused: boolean('paused').notNull().default(false),
  requestsPerMinute: integer('requests_per_minute'),
  alertUsdMicros: bigint('alert_usd_micros', { mode: 'bigint' }),
  windowStart: timestamp('window_start', { withTimezone: true }),
  windowCount: integer('window_count').notNull().default(0),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull(),
}, (table) => [uniqueIndex('shared_runtime_controls_scope_idx').on(table.tenantId, table.product)]);

// Ops-only immutable policy revisions; never serialize in tenant audit logs.
export const sharedRuntimeControlEvents = appSchema.table('shared_runtime_control_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  controlId: uuid('control_id').notNull(),
  tenantId: uuid('tenant_id').notNull(),
  product: varchar('product', { length: 32 }).$type<'ai-workspace' | 'studio'>().notNull(),
  version: integer('version').notNull(),
  actor: text('actor').notNull(),
  reason: text('reason').notNull(),
  previous: jsonb('previous'),
  next: jsonb('next').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}, (table) => [uniqueIndex('shared_runtime_control_events_version_idx').on(table.controlId, table.version)]);

// First reviewed observation per policy version and alert state; Ops only.
export const sharedRuntimeAlertReviews = appSchema.table('shared_runtime_alert_reviews', {
  id: uuid('id').defaultRandom().primaryKey(),
  controlId: uuid('control_id').notNull(),
  tenantId: uuid('tenant_id').notNull(),
  product: varchar('product', { length: 32 }).$type<'ai-workspace' | 'studio'>().notNull(),
  policyVersion: integer('policy_version').notNull(),
  status: varchar('status', { length: 32 }).notNull(),
  actor: text('actor').notNull(),
  evidence: jsonb('evidence').notNull(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }).notNull(),
}, (table) => [uniqueIndex('shared_runtime_alert_reviews_identity_idx').on(table.controlId, table.policyVersion, table.status)]);
