import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { users } from './auth';
import { projects } from './projects';
import { appSchema } from './schema';

export const workspaceResearchSources = appSchema.table('workspace_research_sources', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 200 }).notNull(),
  content: text('content').notNull(),
  sourceUrl: text('source_url'),
  fingerprint: varchar('fingerprint', { length: 64 }).notNull(),
  byteLength: integer('byte_length').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  foreignKey({name:'workspace_research_sources_project_fk',columns:[table.tenantId,table.projectId],foreignColumns:[projects.tenantId,projects.id]}).onDelete('cascade'),
  uniqueIndex('workspace_research_sources_fingerprint_idx').on(table.tenantId,table.projectId,table.userId,table.fingerprint),
  index('workspace_research_sources_owner_idx').on(table.tenantId,table.projectId,table.userId,table.createdAt),
  check('workspace_research_sources_size_check',sql`${table.byteLength} BETWEEN 1 AND 16000 AND ${table.byteLength} = octet_length(${table.content})`),
]);
