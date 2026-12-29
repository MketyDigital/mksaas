import type { Database } from '@/shared/db';
import { advanceVideoIndex } from '@/shared/media/video-index-lifecycle';
import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';
import { createVideoIndexStore } from '@/shared/media/video-index-store';
import type { createAzureVideoIndexerTransport } from '@/shared/media/video-indexer-transport';

type Transport = Pick<ReturnType<typeof createAzureVideoIndexerTransport>, 'poll'>;

/** Bind the on-demand lifecycle to the durable PostgreSQL store. Provider
 * submission must go through a caller-supplied commercial admission wrapper;
 * raw transport.submit is intentionally not accepted here.
 */
export function createStudioVideoIndexAdvancer(input: {
  database: Database;
  transport: Transport;
  authorize(scope: VideoIndexScope, signal: AbortSignal): Promise<void>;
  requireDispatchReady?(scope: VideoIndexScope, signal: AbortSignal): Promise<void>;
  reserveAndSubmit(scope: VideoIndexScope, key: string, signal: AbortSignal): Promise<string>;
}) {
  return async (scope: VideoIndexScope, signal: AbortSignal) => {
    const store = await createVideoIndexStore(input.database, scope);
    return advanceVideoIndex(scope, {
      authorize: (candidate) => input.authorize(candidate, signal),
      read: (key) => store.read(key),
      claim: async (key) => {
        await input.requireDispatchReady?.(scope, signal);
        signal.throwIfAborted();
        return store.claim(key);
      },
      transition: (key, expected, next) => store.transition(key, expected, next),
      submit: (candidate, key, stop) => {
        stop.throwIfAborted();
        return input.reserveAndSubmit(candidate, key, stop);
      },
      poll: (candidate, providerId, stop) => input.transport.poll(candidate, providerId, stop),
    }, signal);
  };
}
