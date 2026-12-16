import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import type { PrivateArtifactReadSigner } from './private-artifact-grants';

/** The client must be dedicated to the configured R2 account and private bucket. */
export function createR2ArtifactReadSigner(client: S3Client, bucket: string): PrivateArtifactReadSigner {
  return {
    provider: 'cloudflare-r2',
    async signRead(key, expiresIn, signal) {
      signal.throwIfAborted();
      // Keep downloads out of a browser document context, even for older artifact types.
      const url = await getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          ResponseContentDisposition: 'attachment',
          ResponseCacheControl: 'private, no-store',
        }),
        { expiresIn },
      );
      signal.throwIfAborted();
      return url;
    },
  };
}
