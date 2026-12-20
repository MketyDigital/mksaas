import { sql } from 'drizzle-orm';
import { boolean, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { appSchema } from './schema';
export const workspaceSpeechRoutes = appSchema.table('workspace_speech_routes', {
  id: uuid('id').defaultRandom().primaryKey(),
  capability: varchar('capability', { length: 40 }).notNull(),
  rateVersion: varchar('rate_version', { length: 80 }).notNull(),
  policy: jsonb('policy').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  approvedBy: text('approved_by').notNull(),
  approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
  changedBy: text('changed_by').notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull(),
}, (table) => [uniqueIndex('workspace_speech_routes_rate_capability_idx').on(table.rateVersion, table.capability),
  uniqueIndex('workspace_speech_routes_active_idx').on(table.capability).where(sql`${table.enabled} = true`)]);
