import { z } from 'zod';

import { MAX_PRIVATE_MEDIA_BYTES } from '@/shared/infrastructure/private-artifact-content';
import { STUDIO_MEDIA_PLAN_BYTES } from '@/shared/infrastructure/studio-large-media-plan';

export const STUDIO_MULTIPART_ANALYSIS_BYTES = 96_000_000;
// Azure Video Indexer URL ingestion and Studio's direct-upload envelope both top out at 30 GB.
export const STUDIO_MANAGED_ANALYSIS_BYTES = Math.min(30_000_000_000, STUDIO_MEDIA_PLAN_BYTES.enterprise);

const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const studioAnalysisSourceSchema = z.strictObject({
  artifactId: id,
  revisionId: id,
  rightsDecisionId: id,
  termsSha256: digest,
  sha256: digest,
  byteLength: z.number().int().positive(),
  contentType: z.enum(['video/mp4', 'audio/wav']),
}).refine(({ byteLength, contentType }) => byteLength <= (
  contentType === 'video/mp4' ? STUDIO_MANAGED_ANALYSIS_BYTES : MAX_PRIVATE_MEDIA_BYTES
), { path: ['byteLength'], message: 'Studio analysis source exceeds its media limit.' });

export type StudioAnalysisSource = z.infer<typeof studioAnalysisSourceSchema>;

export function studioManagedAnalysisEnabled() {
  return process.env.MKETY_STUDIO_LARGE_ANALYSIS_ENABLED === 'true' &&
    process.env.MKETY_STUDIO_SEEKABLE_PROBE_ENABLED === 'true' &&
    process.env.MKETY_STUDIO_MANAGED_INDEXER_SOURCE_ENABLED === 'true';
}
