import { boolean, jsonb, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';

import { productContracts } from './product-contracts';
import { appSchema } from './schema';

export const studioMediaPolicies = appSchema.table('studio_media_policies', {
  id: uuid('id').defaultRandom().primaryKey(),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  projectId: uuid('project_id').notNull(),
  kind: varchar('kind', { length: 40 }).notNull(),
  rateVersion: varchar('rate_version', { length: 80 }).notNull(),
  policy: jsonb('policy').$type<Record<string, unknown>>().notNull(),
  evidenceRef: varchar('evidence_ref', { length: 160 }).notNull(),
  approvedBy: varchar('approved_by', { length: 200 }).notNull(),
  enabled: boolean('enabled').default(false).notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).defaultNow().notNull(),
});
export const studioMediaMeterEvidence = appSchema.table('studio_media_meter_evidence', {
  id: uuid('id').defaultRandom().primaryKey(),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  requestKey: varchar('request_key', { length: 160 }).notNull(),
  receipt: jsonb('receipt').$type<Record<string, unknown>>().notNull(),
  evidenceRef: varchar('evidence_ref', { length: 160 }).notNull(),
  reviewedBy: varchar('reviewed_by', { length: 200 }).notNull(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }).defaultNow().notNull(),
});
