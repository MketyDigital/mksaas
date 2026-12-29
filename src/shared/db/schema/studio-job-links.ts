import { index, text, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

import { productContracts } from './product-contracts';
import { appSchema } from './schema';
import { sharedJobs } from './shared-jobs';

export const studioJobLinks = appSchema.table('studio_job_links', {
  jobId: uuid('job_id').primaryKey().references(() => sharedJobs.id, { onDelete: 'restrict' }),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  termsSha256: varchar('terms_sha256', { length: 64 }).notNull(),
  requestSha256: varchar('request_sha256', { length: 64 }).notNull(),
  capability: varchar('capability', { length: 40 }).notNull(),
  evidenceRef: varchar('evidence_ref', { length: 160 }).notNull(),
  approvedBy: text('approved_by').notNull(),
  approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
}, (table) => [index('studio_job_links_contract_idx').on(table.contractId)]);
