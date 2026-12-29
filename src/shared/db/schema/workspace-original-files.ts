import { index, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

import { privateArtifactRevisions } from './private-artifact-revisions';
import { appSchema } from './schema';

/** Ownership metadata. Keep the claim even when hidden: storage capacity is
 * not reclaimed until an independently verified physical deletion. */
export const workspaceOriginalFiles = appSchema.table('workspace_original_files', {
  artifactId: uuid('artifact_id').primaryKey().references(() => privateArtifactRevisions.artifactId, { onDelete: 'restrict' }),
  userId: text('user_id').notNull(),
  name: varchar('name', { length: 160 }).notNull(),
  hiddenAt: timestamp('hidden_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index('workspace_original_files_owner_idx').on(table.userId,table.createdAt)]);
