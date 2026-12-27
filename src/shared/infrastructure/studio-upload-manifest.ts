import { z } from 'zod';

import { STUDIO_LARGE_UPLOAD_BYTES } from './studio-upload-limits';

export const STUDIO_UPLOAD_BLOCK_BYTES = 2_000_000;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const studioUploadManifest = z.strictObject({
  byteLength: z.number().int().min(1).max(STUDIO_LARGE_UPLOAD_BYTES),
  sha256: digest,
  chunkSha256: z.array(digest).min(1).max(STUDIO_LARGE_UPLOAD_BYTES / STUDIO_UPLOAD_BLOCK_BYTES),
}).refine(value => value.chunkSha256.length === Math.ceil(value.byteLength / STUDIO_UPLOAD_BLOCK_BYTES));

export type StudioUploadManifest = z.infer<typeof studioUploadManifest>;

export function studioUploadBlockLength(manifest: StudioUploadManifest, index: number) {
  if (!Number.isInteger(index) || index < 0 || index >= manifest.chunkSha256.length) {
    throw new Error('Invalid Studio upload block.');
  }
  return Math.min(STUDIO_UPLOAD_BLOCK_BYTES, manifest.byteLength - index * STUDIO_UPLOAD_BLOCK_BYTES);
}
