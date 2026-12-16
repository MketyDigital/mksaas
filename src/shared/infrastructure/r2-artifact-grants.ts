import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import type { PrivateArtifactReadSigner } from './private-artifact-grants';
import type { PrivateArtifactUploadSigner } from './private-artifact-uploads';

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

export function createR2ArtifactUploadSigner(client: S3Client, bucket: string): PrivateArtifactUploadSigner {
  return {
    provider: 'cloudflare-r2',
    async signUpload(key, { byteLength, contentType, expiresInSeconds }, signal) {
      signal.throwIfAborted();
      const signingDate = new Date();
      signingDate.setMilliseconds(0);
      const url = await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          ContentLength: byteLength,
          ContentType: contentType,
          IfNoneMatch: '*',
        }),
        {
          expiresIn: expiresInSeconds,
          signingDate,
          signableHeaders: new Set(['content-length', 'content-type', 'if-none-match']),
        },
      );
      signal.throwIfAborted();
      // Fetch supplies Content-Length from the exact Blob body. If it differs, the signature fails.
      const signed = new Set(new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';'));
      if (['content-length', 'content-type', 'if-none-match'].some((header) => !signed.has(header))) {
        throw new Error('Private upload signature does not bind the required headers.');
      }
      return {
        url,
        expiresAt: new Date(signingDate.getTime() + expiresInSeconds * 1000).toISOString(),
        requiredHeaders: { 'Content-Type': contentType, 'If-None-Match': '*' },
      };
    },
  };
}
