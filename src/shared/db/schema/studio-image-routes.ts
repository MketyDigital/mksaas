import { boolean, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { aiProviderConnections } from './ai-runtime';
import { appSchema } from './schema';

/** Separate Studio-only, immutable rate-version routes; no implicit fallback. */
export const studioImageRoutes = appSchema.table('studio_image_routes', {
  id: uuid('id').defaultRandom().primaryKey(),
  connectionId: uuid('connection_id').notNull().references(() => aiProviderConnections.id, { onDelete: 'restrict' }),
  resource: varchar('resource', { length: 63 }).notNull(),
  deployment: varchar('deployment', { length: 100 }).notNull(),
  modelVersion: varchar('model_version', { length: 100 }).notNull(),
  rateVersion: varchar('rate_version', { length: 80 }).notNull(),
  tariff: jsonb('tariff').notNull(),
  sizes: jsonb('sizes').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  approvedBy: text('approved_by').notNull(),
  approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
  changedBy: text('changed_by').notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull(),
}, (table) => [
  uniqueIndex('studio_image_routes_rate_version_idx').on(table.rateVersion),
]);
