import { sql } from 'drizzle-orm';
import { check, foreignKey, jsonb, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

import type { VideoIndexScope, VideoIndexRecordState } from '@/shared/media/video-index-lifecycle';

import { projects } from './projects';
import { appSchema } from './schema';

export const videoIndexCache = appSchema.table('video_index_cache', {
  key: varchar('key', { length: 64 }).primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  scope: jsonb('scope').$type<VideoIndexScope>().notNull(),
  state: jsonb('state').$type<VideoIndexRecordState>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  foreignKey({ name: 'video_index_cache_project_fk', columns: [table.tenantId, table.projectId],
    foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  check('video_index_cache_state_check', sql`${table.state}->>'state' IN ('dispatching','pending','completed','failed','reconcile')`),
]);
