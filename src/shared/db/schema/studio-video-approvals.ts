import { boolean, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { productContracts } from './product-contracts';
import { appSchema } from './schema';

export const studioVideoApprovals = appSchema.table('studio_video_approvals', {
  id: uuid('id').defaultRandom().primaryKey(),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  projectId: uuid('project_id').notNull(),
  routeId: uuid('route_id').notNull(),
  termsSha256: varchar('terms_sha256', { length: 64 }).notNull(),
  policy: jsonb('policy').notNull(),
  license: jsonb('license').notNull(),
  enabled: boolean('enabled').notNull().default(false),
  approvedBy: text('approved_by').notNull(),
  approvedAt: timestamp('approved_at', { withTimezone: true }).defaultNow().notNull(),
  changedBy: text('changed_by').notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [uniqueIndex('studio_video_approvals_scope_idx').on(table.contractId, table.projectId, table.routeId)]);
