import { app } from '@azure/functions';
import { ManagedIdentityCredential } from '@azure/identity';

import { createSharedJobWorker } from '@/features/ai-runtime/server/shared-job-worker';
import { createAzureJobDelivery } from '@/shared/infrastructure/azure-job-delivery';
import type { JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import type { JobProviderStatusLookup } from '@/shared/infrastructure/job-provider-status';

import { registerSharedJobTriggers } from './triggers';

export function startSharedJobFunctions(
  handlers: ReadonlyMap<string, JobHandlerRegistration>,
  statusLookups?: ReadonlyMap<string, JobProviderStatusLookup>,
) {
  const account = process.env.MKETY_SHARED_JOB_STORAGE_ACCOUNT ?? '';
  const queueName = process.env.MKETY_SHARED_JOB_QUEUE ?? '';
  if (!process.env.DATABASE_URL) throw new Error('Shared jobs require a database connection.');
  if (handlers.size && process.env.MKETY_SHARED_JOB_STORAGE__queueServiceUri !== `https://${account}.queue.core.windows.net`) {
    throw new Error('The shared job sender and trigger must use the same Azure Storage account.');
  }
  const identity = process.env.MKETY_SHARED_JOB_STORAGE__clientId;
  if (handlers.size && identity && process.env.MKETY_SHARED_JOB_STORAGE__credential !== 'managedidentity') {
    throw new Error('A user-assigned queue identity requires the managedidentity binding credential.');
  }
  const credential = identity ? new ManagedIdentityCredential({ clientId: identity }) : new ManagedIdentityCredential();
  const queue = createAzureJobDelivery({
    account,
    queue: queueName,
    async getStorageToken(signal) {
      const token = await credential.getToken('https://storage.azure.com/.default', { abortSignal: signal });
      if (!token?.token) throw new Error('Azure Storage managed identity returned no token.');
      return token.token;
    },
  });
  const worker = createSharedJobWorker({
    lease: { maxAttempts: 3, leaseMs: 600_000, retryDelayMs: 60_000 },
    queue,
    handlers,
    statusLookups,
    allowT4: process.env.MKETY_SHARED_JOB_ALLOW_T4 === 'true',
  });
  registerSharedJobTriggers(app, worker, queueName, handlers.size > 0);
}
