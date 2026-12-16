import type { Database } from '@/shared/db';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import {
  createPrivateArtifactContent,
  type PrivateObjectContent,
} from '@/shared/infrastructure/private-artifact-content';
import {
  grantPrivateArtifactRead,
  type PrivateArtifactReadSigner,
} from '@/shared/infrastructure/private-artifact-grants';

import {
  createPrivateArtifactUploads,
  type PrivateArtifactUploadSigner,
} from '@/shared/infrastructure/private-artifact-uploads';

import { createMediaCapability, createTranscriptionCapability } from '../providers/capability-transports';

type Storage = PrivateObjectContent['provider'];

/** Construct adapters from server-owned provider configuration and request database. */
export function createPrivateMediaCapabilities(input: {
  db: Pick<Database, 'insert' | 'select' | 'update'>;
  stores: ReadonlyMap<Storage, PrivateObjectContent>;
  active: Storage;
  fetcher?: typeof fetch;
  uploadSigners?: ReadonlyMap<Storage, PrivateArtifactUploadSigner>;
  readSigners?: ReadonlyMap<Storage, PrivateArtifactReadSigner>;
}) {
  const index = createPostgresArtifactIndex(input.db);
  const content = createPrivateArtifactContent({
    index,
    stores: input.stores,
    active: input.active,
  });
  return {
    uploads: input.uploadSigners
      ? createPrivateArtifactUploads({
          index,
          stores: input.stores,
          active: input.active,
          signers: input.uploadSigners,
        })
      : undefined,
    download(
      request: Pick<
        Parameters<typeof grantPrivateArtifactRead>[0],
        'scope' | 'artifactId' | 'expiresInSeconds' | 'signal'
      >,
    ) {
      if (!input.readSigners) throw new Error('Private media downloads are unavailable.');
      return grantPrivateArtifactRead({ ...request, index, signers: input.readSigners });
    },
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
