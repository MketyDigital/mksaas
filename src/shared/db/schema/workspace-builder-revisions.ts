import { sql } from 'drizzle-orm';
import { check, foreignKey, integer, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import type { BuilderRevision } from '@/features/projects/workspaces/ai/builder-revision';

import { users } from './auth';
import { projects } from './projects';
import { appSchema } from './schema';

// One private draft history per project member. No deployment authority.
export const workspaceBuilderRevisions = appSchema.table('workspace_builder_revisions', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull(),
  sha256: varchar('sha256', { length: 64 }).notNull(),
  manifest: jsonb('manifest').$type<BuilderRevision>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  foreignKey({ name: 'workspace_builder_project_scope_fk', columns: [table.tenantId, table.projectId],
    foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  uniqueIndex('workspace_builder_revision_order_idx').on(table.tenantId, table.projectId, table.userId, table.ordinal),
  check('workspace_builder_revision_ordinal_check', sql`${table.ordinal} BETWEEN 1 AND 50`),
]);
