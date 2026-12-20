import { check, foreignKey, timestamp, uniqueIndex, uuid, varchar, text } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

import { projects } from './projects';
import { appSchema } from './schema';

export const workspaceGithubWrites = appSchema.table('workspace_github_writes', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  operationKey: uuid('operation_key').notNull(),
  connectionId: uuid('connection_id').notNull(),
  approvedBy: text('approved_by').notNull(),
  proposalSha256: varchar('proposal_sha256', { length: 64 }).notNull(),
  branch: varchar('branch', { length: 100 }).notNull(),
  baseSha: varchar('base_sha', { length: 40 }).notNull(),
  commitSha: varchar('commit_sha', { length: 40 }),
  pullUrl: text('pull_url'),
  status: varchar('status', { length: 24 }).notNull().default('claimed'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (table) => [
  foreignKey({ name: 'workspace_github_writes_project_fk', columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  uniqueIndex('workspace_github_writes_operation_idx').on(table.tenantId, table.projectId, table.operationKey),
  check('workspace_github_writes_status_check', sql`${table.status} IN ('claimed', 'completed', 'unknown')`),
]);
