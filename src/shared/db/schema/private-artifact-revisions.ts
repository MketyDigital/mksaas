import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, jsonb, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import type { ArtifactProduct, ArtifactStorageProvider } from '@/shared/infrastructure/private-artifacts';

import { projects } from './projects';
import { appSchema } from './schema';

export const privateArtifactRevisions = appSchema.table(
  'private_artifact_revisions',
  {
    artifactId: uuid('artifact_id').defaultRandom().primaryKey(),
    revisionId: uuid('revision_id').defaultRandom().notNull(),
    tenantId: uuid('tenant_id').notNull(),
    projectId: uuid('project_id').notNull(),
    product: varchar('product', { length: 32 }).$type<ArtifactProduct>().notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 200 }).notNull(),
    storage: varchar('storage', { length: 32 }).$type<ArtifactStorageProvider>().notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    byteLength: bigint('byte_length', { mode: 'number' }).notNull(),
    contentType: varchar('content_type', { length: 127 }).notNull(),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    retirementReview: jsonb('retirement_review'),
    storageDeleteAcceptedAt: timestamp('storage_delete_accepted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'private_artifact_revisions_project_scope_fk',
      columns: [table.tenantId, table.projectId],
      foreignColumns: [projects.tenantId, projects.id],
    }).onDelete('restrict'),
    uniqueIndex('private_artifact_revisions_scope_request_idx').on(
      table.tenantId,
      table.projectId,
      table.product,
      table.idempotencyKey,
    ),
    check(
      'private_artifact_revisions_product_check',
      sql`${table.product} IN ('ai-workspace', 'studio', 'factsport-tv')`,
    ),
    check('private_artifact_revisions_storage_check', sql`${table.storage} IN ('azure-blob', 'cloudflare-r2')`),
    check('private_artifact_revisions_digest_check', sql`${table.sha256} ~ '^[a-f0-9]{64}$'`),
    check('private_artifact_revisions_size_check', sql`${table.byteLength} BETWEEN 1 AND 24000000 OR (${table.byteLength} BETWEEN 24000001 AND 96000000 AND ${table.product} = 'studio' AND ${table.storage} = 'azure-blob' AND ${table.contentType} = 'video/mp4' AND ${table.idempotencyKey} ~ '^client-upload:studio-[a-f0-9-]{36}-[a-f0-9]{64}-[a-f0-9]{64}$') OR (${table.byteLength} BETWEEN 1 AND 30000000000 AND ${table.product} = 'studio' AND ${table.storage} = 'azure-blob' AND ${table.contentType} = 'video/mp4' AND ${table.idempotencyKey} ~ '^client-upload:studio-[a-f0-9-]{36}-[a-f0-9]{64}-[a-f0-9]{64}-direct$') OR (${table.byteLength} BETWEEN 1 AND 5000000000 AND ${table.product} = 'studio' AND ${table.storage} = 'azure-blob' AND ${table.contentType} = 'video/mp4' AND ${table.idempotencyKey} ~ '^studio-output:[a-f0-9-]{36}:[a-f0-9]{64}$')`),
    check('private_artifact_revisions_request_check', sql`length(btrim(${table.idempotencyKey})) > 0`),
  ],
);
