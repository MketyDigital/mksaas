import { jsonb, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { privateArtifactRevisions } from './private-artifact-revisions';
import { productContracts } from './product-contracts';
import { appSchema } from './schema';

/** One reviewed grant per artifact and agreement version. Derivation requires explicit policy opt-in. */
export const studioArtifactRights = appSchema.table('studio_artifact_rights', {
  id: uuid('id').defaultRandom().primaryKey(),
  artifactId: uuid('artifact_id').notNull().references(() => privateArtifactRevisions.artifactId, { onDelete: 'restrict' }),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  revisionId: uuid('revision_id').notNull(),
  sha256: varchar('sha256', { length: 64 }).notNull(),
  termsSha256: varchar('terms_sha256', { length: 64 }).notNull(),
  capabilities: jsonb('capabilities').notNull(),
  derivedReusePolicySha256: varchar('derived_reuse_policy_sha256', { length: 64 }),
  rightsUntil: timestamp('rights_until', { withTimezone: true }).notNull(),
  retainUntil: timestamp('retain_until', { withTimezone: true }).notNull(),
  evidenceRef: varchar('evidence_ref', { length: 160 }).notNull(),
  approvedBy: text('approved_by').notNull(),
  approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
  revokedBy: text('revoked_by'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('studio_artifact_rights_artifact_contract_idx').on(table.artifactId, table.contractId),
]);
