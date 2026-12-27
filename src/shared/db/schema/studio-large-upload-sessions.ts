import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, jsonb, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { productContracts } from './product-contracts';
import { appSchema } from './schema';

// Separate from the legacy artifact index until verified storage is promoted.
export const studioLargeUploadSessions = appSchema.table('studio_large_upload_sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  contractId: uuid('contract_id').notNull(),
  tenantId: uuid('tenant_id').notNull(),
  projectId: uuid('project_id').notNull(),
  operationSha256: varchar('operation_sha256', { length: 64 }).notNull(),
  manifestSha256: varchar('manifest_sha256', { length: 64 }).notNull(),
  manifest: jsonb('manifest').$type<Record<string, unknown>>().notNull(),
  byteLength: bigint('byte_length', { mode: 'number' }).notNull(),
  status: varchar('status', { length: 16 }).default('reserved').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  grantExpiresAt: timestamp('grant_expires_at', { withTimezone: true }),
  releasedAt: timestamp('released_at', { withTimezone: true }),
}, table => [
  foreignKey({ name: 'studio_large_upload_contract_fk', columns: [table.contractId], foreignColumns: [productContracts.id] }).onDelete('restrict'),
  uniqueIndex('studio_large_upload_operation_idx').on(table.contractId, table.operationSha256),
  check('studio_large_upload_size_check', sql`${table.byteLength} BETWEEN 1 AND 30000000000`),
  check('studio_large_upload_status_check', sql`${table.status} IN ('reserved', 'released')`),
  check('studio_large_upload_digest_check', sql`${table.operationSha256} ~ '^[a-f0-9]{64}$' AND ${table.manifestSha256} ~ '^[a-f0-9]{64}$'`),
  check('studio_large_upload_release_check', sql`(${table.status} = 'reserved' AND ${table.releasedAt} IS NULL) OR (${table.status} = 'released' AND ${table.releasedAt} IS NOT NULL)`),
]);

