import type { Database } from '@/shared/db';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import {
  createPrivateArtifactContent,
  type PrivateObjectContent,
} from '@/shared/infrastructure/private-artifact-content';

import { createMediaCapability, createTranscriptionCapability } from '../providers/capability-transports';

type Storage = PrivateObjectContent['provider'];

/** Construct adapters from server-owned provider configuration and request database. */
export function createPrivateMediaCapabilities(input: {
  db: Pick<Database, 'insert' | 'select' | 'update'>;
  stores: ReadonlyMap<Storage, PrivateObjectContent>;
  active: Storage;
  fetcher?: typeof fetch;
}) {
  const content = createPrivateArtifactContent({
    index: createPostgresArtifactIndex(input.db),
    stores: input.stores,
    active: input.active,
  });
  return {
    media(route: Parameters<typeof createMediaCapability>[0], config: Parameters<typeof createMediaCapability>[1]) {
      return createMediaCapability(route, config, content.store, input.fetcher);
    },
    transcription(
      route: Parameters<typeof createTranscriptionCapability>[0],
      config: Parameters<typeof createTranscriptionCapability>[1],
    ) {
      return createTranscriptionCapability(route, config, content, input.fetcher);
    },
  };
}
