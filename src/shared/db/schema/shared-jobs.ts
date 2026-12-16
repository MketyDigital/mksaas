import { sql } from 'drizzle-orm';
import { check, foreignKey, index, jsonb, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import type { JobState } from '@/shared/infrastructure/job-delivery';
import type { JobInputs } from '@/shared/infrastructure/job-inputs';
import type { ArtifactProduct } from '@/shared/infrastructure/private-artifacts';

import { projects } from './projects';
import { appSchema } from './schema';

export const sharedJobs = appSchema.table(
  'shared_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    projectId: uuid('project_id').notNull(),
    product: varchar('product', { length: 32 }).$type<ArtifactProduct>().notNull(),
    operation: varchar('operation', { length: 64 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).notNull(),
    requestSha256: varchar('request_sha256', { length: 64 }).notNull(),
    inputs: jsonb('inputs').$type<JobInputs>(),
    state: jsonb('state').$type<JobState>().notNull(),
    // A queued job retains its delivery marker until claimed. Losing a queue
    // message or crashing after sending one therefore only causes redispatch.
    deliveryAt: timestamp('delivery_at', { withTimezone: true }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: 'shared_jobs_project_scope_fk',
      columns: [table.tenantId, table.projectId],
      foreignColumns: [projects.tenantId, projects.id],
    }).onDelete('restrict'),
    uniqueIndex('shared_jobs_request_idx').on(
      table.tenantId,
      table.projectId,
      table.product,
      table.operation,
      table.idempotencyKey,
    ),
    index('shared_jobs_delivery_idx')
      .on(table.deliveryAt)
      .where(sql`${table.deliveryAt} IS NOT NULL`),
    index('shared_jobs_expiry_idx')
      .on(table.leaseUntil)
      .where(sql`${table.leaseUntil} IS NOT NULL`),
    check('shared_jobs_product_check', sql`${table.product} IN ('ai-workspace', 'studio', 'factsport-tv')`),
    check('shared_jobs_digest_check', sql`${table.requestSha256} ~ '^[a-f0-9]{64}$'`),
  ],
);
