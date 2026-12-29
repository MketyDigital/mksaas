import { sql } from 'drizzle-orm';
import { check, index, jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { productContracts } from './product-contracts';
import { appSchema } from './schema';
import { sharedJobs } from './shared-jobs';

export const studioVideoRequests = appSchema.table('studio_video_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  projectId: uuid('project_id').notNull(),
  requestedBy: text('requested_by').notNull(),
  operationKey: uuid('operation_key').notNull(),
  termsSha256: varchar('terms_sha256', { length: 64 }).notNull(),
  request: jsonb('request').notNull(),
  status: varchar('status', { length: 16 }).notNull().default('submitted'),
  jobId: uuid('job_id').references(() => sharedJobs.id, { onDelete: 'restrict' }),
  reviewedBy: text('reviewed_by'),
  reviewEvidenceRef: varchar('review_evidence_ref', { length: 160 }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('studio_video_requests_operation_idx').on(table.contractId, table.requestedBy, table.operationKey),
  index('studio_video_requests_status_idx').on(table.status, table.createdAt),
  check('studio_video_requests_status_check', sql`(${table.status} = 'submitted' AND ${table.jobId} IS NULL AND ${table.reviewedAt} IS NULL) OR (${table.status} = 'rejected' AND ${table.jobId} IS NULL AND ${table.reviewedAt} IS NOT NULL) OR (${table.status} = 'queued' AND ${table.jobId} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL)`),
]);
