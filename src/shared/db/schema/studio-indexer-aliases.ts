import { sql } from 'drizzle-orm';
import { bigint, check, index, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { productContracts } from './product-contracts';
import { productEngagements } from './product-engagements';
import { appSchema } from './schema';
import { studioLargeUploadSessions } from './studio-large-upload-sessions';

export const studioIndexerAliases = appSchema.table('studio_indexer_aliases', {
  id: uuid('id').defaultRandom().primaryKey(),
  engagementId: uuid('engagement_id').notNull().references(() => productEngagements.id, { onDelete: 'restrict' }),
  contractId: uuid('contract_id').notNull().references(() => productContracts.id, { onDelete: 'restrict' }),
  uploadSessionId: uuid('upload_session_id').notNull().references(() => studioLargeUploadSessions.id, { onDelete: 'restrict' }),
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  artifactId: uuid('artifact_id').notNull(),
  revisionId: uuid('revision_id').notNull(),
  rightsDecisionId: uuid('rights_decision_id').notNull(),
  termsSha256: varchar('terms_sha256', { length: 64 }).notNull(),
  manifestSha256: varchar('manifest_sha256', { length: 64 }).notNull(),
  sha256: varchar('sha256', { length: 64 }).notNull(),
  byteLength: bigint('byte_length', { mode: 'number' }).notNull(),
  account: varchar('account', { length: 24 }).notNull(),
  container: varchar('container', { length: 63 }).notNull(),
  canonicalContainer: varchar('canonical_container', { length: 63 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  attemptId: uuid('attempt_id'),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  versionId: varchar('version_id', { length: 28 }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
}, table => [
  uniqueIndex('studio_indexer_alias_object_idx').on(table.account, table.container, table.tenantId,
    table.projectId, table.artifactId, table.revisionId),
  index('studio_indexer_alias_engagement_idx').on(table.engagementId),
  check('studio_indexer_alias_bytes_check', sql`${table.byteLength} BETWEEN 96000001 AND 30000000000`),
  check('studio_indexer_alias_digest_check', sql`${table.termsSha256} ~ '^[a-f0-9]{64}$' AND ${table.manifestSha256} ~ '^[a-f0-9]{64}$' AND ${table.sha256} ~ '^[a-f0-9]{64}$'`),
  check('studio_indexer_alias_storage_check', sql`${table.container} <> ${table.canonicalContainer}`),
  check('studio_indexer_alias_lease_check', sql`(${table.attemptId} IS NULL) = (${table.leaseExpiresAt} IS NULL)`),
  check('studio_indexer_alias_proof_check', sql`(${table.versionId} IS NULL AND ${table.verifiedAt} IS NULL) OR (${table.versionId} IS NOT NULL AND ${table.verifiedAt} IS NOT NULL AND ${table.attemptId} IS NOT NULL AND ${table.verifiedAt} < ${table.leaseExpiresAt})`),
]);
