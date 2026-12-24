import type { app, StorageQueueFunctionOptions } from '@azure/functions';

import type { createSharedJobWorker } from '@/features/ai-runtime/server/shared-job-worker';

type Worker = ReturnType<typeof createSharedJobWorker>;
type Functions = Pick<typeof app, 'timer'> & {
  storageQueue(name: string, options: StorageQueueFunctionOptions<unknown>): void;
};

export function registerSharedJobTriggers(
  functions: Functions,
  worker: Worker,
  queueName: string,
  hasHandlers: boolean,
  recoverSandboxes?: (signal: AbortSignal) => Promise<{ sandboxRevoked: number; sandboxHeld: number }>,
) {
  if (hasHandlers) {
    functions.storageQueue('consumeSharedJob', {
      queueName,
      connection: 'MKETY_SHARED_JOB_STORAGE',
      handler: async (message, context) => {
        const result = await worker.consume(message, AbortSignal.timeout(11 * 60_000));
        if (result === 'invalid-message') context.warn('Ignored malformed shared job message.');
      },
    });
    functions.timer('relaySharedJobs', {
      schedule: '0 * * * * *',
      useMonitor: true,
      handler: async (_timer, context) => {
        const counts = await worker.relay(20);
        if (counts.sent < counts.attempted) context.warn('Some shared job messages remain pending.', counts);
      },
    });
  }

  // Recovery can remain configured while all execution routes are disabled.
  // A separate monitored trigger avoids dependence on accounting recovery.
  if (recoverSandboxes) {
    functions.timer('recoverWorkspaceSandboxes', {
      schedule: '0 */2 * * * *',
      useMonitor: true,
      handler: async (_timer, context) => {
        const counts = await recoverSandboxes(AbortSignal.timeout(90_000));
        if (counts.sandboxHeld) context.warn('Some sandbox revocations remain unconfirmed.', counts);
        else context.log('Sandbox recovery completed.', counts);
      },
    });
  }

  functions.timer('recoverSharedJobs', {
    schedule: '0 */5 * * * *',
    useMonitor: true,
    handler: async (_timer, context) => {
      const counts = await worker.recover(20);
      context.log('Shared job recovery completed.', counts);
    },
  });
}
