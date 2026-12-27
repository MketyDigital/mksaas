import { z } from 'zod';

// Proposed maximums for the separately provisioned media pipeline. These
// are not entitlements and must not replace the existing upload route cap.
export const STUDIO_MEDIA_PLAN_BYTES = {
  standard: 500_000_000,
  professional: 5_000_000_000,
  enterprise: 30_000_000_000,
} as const;
export const STUDIO_EXPORT_PLAN_BYTES = 5_000_000_000;
export const STUDIO_V2_BLOCK_BYTES = 8_000_000;
export const STUDIO_V2_MAX_BLOCKS = Math.ceil(STUDIO_MEDIA_PLAN_BYTES.enterprise / STUDIO_V2_BLOCK_BYTES);
export const STUDIO_V2_MAX_MANIFEST_BYTES = 260_000;
const digest = z.string().regex(/^[a-f0-9]{64}$/);

export const studioLargeMediaManifest = z.strictObject({
  version: z.literal(2),
  contentType: z.literal('video/mp4'),
  byteLength: z.number().int().min(1).max(STUDIO_MEDIA_PLAN_BYTES.enterprise),
  sha256: digest,
  chunkSha256: z.array(digest).min(1).max(STUDIO_V2_MAX_BLOCKS),
}).refine(value => value.chunkSha256.length === Math.ceil(value.byteLength / STUDIO_V2_BLOCK_BYTES));

export type StudioLargeMediaManifest = z.infer<typeof studioLargeMediaManifest>;

export function studioLargeMediaBlock(byteLength: number, index: number) {
  if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > STUDIO_MEDIA_PLAN_BYTES.enterprise ||
      !Number.isSafeInteger(index) || index < 0 || index >= Math.ceil(byteLength / STUDIO_V2_BLOCK_BYTES)) {
    throw new Error('Invalid large media block.');
  }
  const offset = index * STUDIO_V2_BLOCK_BYTES;
  return { offset, length: Math.min(STUDIO_V2_BLOCK_BYTES, byteLength - offset) };
}

/** The caller must acquire the agreement lock and persist the claim atomically.
 * This helper alone does not authorize a storage grant. */
export function assertStudioLargeMediaAllowance(
  manifest: StudioLargeMediaManifest,
  allowance: { maxFileBytes: number; totalBytes: bigint; maxFiles: number },
  used: { bytes: bigint; files: bigint },
) {
  const parsed = studioLargeMediaManifest.parse(manifest);
  if (!Number.isSafeInteger(allowance.maxFileBytes) || allowance.maxFileBytes < 1 ||
      allowance.maxFileBytes > STUDIO_MEDIA_PLAN_BYTES.enterprise ||
      !Number.isSafeInteger(allowance.maxFiles) || allowance.maxFiles < 1 ||
      allowance.totalBytes < 0n || used.bytes < 0n || used.files < 0n ||
      parsed.byteLength > allowance.maxFileBytes ||
      used.bytes + BigInt(parsed.byteLength) > allowance.totalBytes ||
      used.files + 1n > BigInt(allowance.maxFiles)) {
    throw new Error('Large media allowance exhausted.');
  }
}

/** Parse a bounded UTF-8 JSON request body, not an HTTP header.
 * The HTTP caller must enforce the byte cap while reading the body as well. */
export function parseStudioLargeMediaManifest(bytes: Uint8Array): StudioLargeMediaManifest {
  if (bytes.byteLength < 1 || bytes.byteLength > STUDIO_V2_MAX_MANIFEST_BYTES) {
    throw new Error('Invalid large media manifest size.');
  }
  return studioLargeMediaManifest.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
}
