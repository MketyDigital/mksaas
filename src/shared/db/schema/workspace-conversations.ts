import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import type { SavedTurnOptions } from '@/features/projects/server/workspace-saved-options';

import { users } from './auth';
import { projects } from './projects';
import { appSchema } from './schema';

// Private Workspace history is not the existing Assistant or Enterprise chat store.
export const workspaceConversations = appSchema.table(
  'workspace_conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    projectId: uuid('project_id').notNull(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 160 }).notNull(),
    nextTurn: integer('next_turn').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'workspace_conversations_project_scope_fk',
      columns: [table.tenantId, table.projectId],
      foreignColumns: [projects.tenantId, projects.id],
    }).onDelete('cascade'),
    index('workspace_conversations_owner_idx').on(table.tenantId, table.projectId, table.userId, table.updatedAt),
  ],
);

export const workspaceConversationTurns = appSchema.table(
  'workspace_conversation_turns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id').notNull(),
    ordinal: integer('ordinal').notNull(),
    operationKey: varchar('operation_key', { length: 100 }).notNull(),
    mode: varchar('mode', { length: 16 }).$type<'chat' | 'prototype'>().notNull(),
    prompt: text('prompt').notNull(),
    options: jsonb('options').$type<SavedTurnOptions>().notNull().default({ nativeSearch: false, sources: [] }),
    answer: text('answer'),
    citations: jsonb('citations').$type<Array<{ url: string; title?: string }>>().notNull().default([]),
    status: varchar('status', { length: 16 }).$type<'pending' | 'completed' | 'interrupted'>().notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({ name: 'workspace_turns_conversation_fk', columns: [table.conversationId], foreignColumns: [workspaceConversations.id] }).onDelete('cascade'),
    uniqueIndex('workspace_turns_order_idx').on(table.conversationId, table.ordinal),
    uniqueIndex('workspace_turns_operation_idx').on(table.conversationId, table.operationKey),
    check('workspace_turns_mode_check', sql`${table.mode} IN ('chat', 'prototype')`),
    check('workspace_turns_status_check', sql`${table.status} IN ('pending', 'completed', 'interrupted')`),
    check('workspace_turns_result_check', sql`(${table.status} = 'pending' AND ${table.answer} IS NULL AND ${table.finishedAt} IS NULL) OR (${table.status} = 'completed' AND ${table.answer} IS NOT NULL AND ${table.finishedAt} IS NOT NULL) OR (${table.status} = 'interrupted' AND ${table.answer} IS NULL AND ${table.finishedAt} IS NOT NULL)`),
  ],
);
