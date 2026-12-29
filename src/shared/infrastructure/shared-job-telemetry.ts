import { sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { sharedJobs } from '@/shared/db/schema';

/** Ops-only aggregate queue evidence. No job payload, tenant identity, lease
 * token or provider credentials are returned. No dispatch or recovery mutation. */
export async function readSharedJobTelemetry(database: Pick<Database, 'select'>) {
  const status = sql`${sharedJobs.state}->>'status'`;
  return database.select({
    product: sharedJobs.product,
    queued: sql<string>`count(*) filter (where ${status} = 'queued')::text`,
    deliveryDue: sql<string>`count(*) filter (where ${status} = 'queued' and ${sharedJobs.deliveryAt} <= now())::text`,
    leased: sql<string>`count(*) filter (where ${status} = 'leased')::text`,
    expiredLeases: sql<string>`count(*) filter (where ${status} = 'leased' and ${sharedJobs.leaseUntil} <= now())::text`,
    reconcile: sql<string>`count(*) filter (where ${status} = 'reconcile')::text`,
    completed: sql<string>`count(*) filter (where ${status} = 'completed')::text`,
    failed: sql<string>`count(*) filter (where ${status} = 'failed')::text`,
    unknown: sql<string>`count(*) filter (where ${status} is null or ${status} not in ('queued','leased','reconcile','completed','failed'))::text`,
  }).from(sharedJobs).groupBy(sharedJobs.product);
}
