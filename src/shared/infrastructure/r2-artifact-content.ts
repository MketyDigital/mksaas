import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';

import type { PrivateObjectContent } from './private-artifact-content';
import { readPrivateObject, verifyPrivateObjectStream } from './read-private-object';

/** The caller supplies a server-configured R2 client and private bucket. */
export function createR2ArtifactContent(client: Pick<S3Client, 'send'>, bucket: string): PrivateObjectContent {
  async function open(key: string, signal: AbortSignal) {
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal });
    if (!response.Body) throw new Error('Private object has no body.');
    return { body: response.Body.transformToWebStream(), length: response.ContentLength };
  }
  return {
    provider: 'cloudflare-r2',
    async read(key, maxBytes, signal) {
      const { body, length } = await open(key, signal);
      return readPrivateObject(body, length, maxBytes, signal);
    },
    async verify(key, expected, signal) {
      const { body, length } = await open(key, signal);
      return verifyPrivateObjectStream(body, length, expected, signal);
    },
    async putIfAbsent(key, bytes, contentType, signal) {
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: bytes,
            ContentType: contentType,
            IfNoneMatch: '*',
          }),
          { abortSignal: signal },
        );
        return 'created';
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          '$metadata' in error &&
          (error.$metadata as { httpStatusCode?: number } | undefined)?.httpStatusCode === 412
        ) {
          return 'exists';
        }
        throw error;
      }
    },
  };
}
