import { db } from '@/shared/db/cloudflare';
import { withRequestDatabase } from '@/shared/db/request';
import { createJobConsumer, type JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import type { JobDelivery, LeasePolicy } from '@/shared/infrastructure/job-delivery';
import type { JobProviderStatusLookup } from '@/shared/infrastructure/job-provider-status';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';

import { recoverSharedJobAccounting } from './shared-job-admission';

/**
 * Server-side composition for queue, outbox and maintenance triggers.
 * Supply product handlers and status adapters from the worker's own deployment.
 */
export function createSharedJobWorker(config: {
  lease: LeasePolicy;
  queue: JobDelivery;
  handlers: ReadonlyMap<string, JobHandlerRegistration>;
  statusLookups?: ReadonlyMap<string, JobProviderStatusLookup>;
  allowT4?: boolean;
}) {
  const repository = createPostgresJobDelivery(db, config.lease, { allowT4: config.allowT4 ?? false });
  const handlers = new Map(config.handlers);
  const routes = new Set(handlers.keys());
  const consume = createJobConsumer({
    ...repository,
    claim: (message) => repository.claim(message, routes),
  }, handlers, createPostgresArtifactIndex(db));
  const statusLookups = new Map(config.statusLookups);
  return {
    consume: (message: unknown, signal: AbortSignal) => withRequestDatabase(() => consume(message, signal)),
    relay: (batchSize = 20) => withRequestDatabase(() => repository.relay(config.queue, batchSize, routes)),
    recover: (batchSize = 20) => recoverSharedJobAccounting(config.lease, batchSize, statusLookups),
  };
}
