import { sql } from 'drizzle-orm';
import { check, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';

import { appSchema } from './schema';
import { sharedJobs } from './shared-jobs';

export const sharedGpuSlots = appSchema.table(
  'shared_gpu_slots',
  {
    accelerator: varchar('accelerator', { length: 4 }).$type<'a100' | 't4'>().primaryKey(),
    jobId: uuid('job_id')
      .notNull()
      .references(() => sharedJobs.id, { onDelete: 'restrict' }),
    leaseToken: uuid('lease_token').notNull(),
    reservedAt: timestamp('reserved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('shared_gpu_slots_job_idx').on(table.jobId),
    check('shared_gpu_slots_accelerator_check', sql`${table.accelerator} IN ('a100', 't4')`),
  ],
);
