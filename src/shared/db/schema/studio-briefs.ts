import { sql } from 'drizzle-orm';
import { check, index, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { users } from './auth';
import { appSchema } from './schema';

export const studioBriefs = appSchema.table('studio_briefs', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  requestKey: uuid('request_key').notNull(),
  title: varchar('title', { length: 160 }).notNull(),
  summary: text('summary').notNull(),
  deliverables: text('deliverables').notNull(),
  timeline: varchar('timeline', { length: 160 }).notNull(),
  status: varchar('status', { length: 24 }).notNull().default('submitted'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  reviewedBy: text('reviewed_by'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  closedBy: text('closed_by'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('studio_briefs_user_request_idx').on(table.userId, table.requestKey),
  index('studio_briefs_status_created_idx').on(table.status, table.createdAt),
  check('studio_briefs_status_check', sql`${table.status} IN ('submitted', 'reviewed', 'closed')`),
]);
