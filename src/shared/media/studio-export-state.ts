import { z } from 'zod';

import { STUDIO_EXPORT_PLAN_BYTES, studioLargeMediaManifest } from '../infrastructure/studio-large-media-plan';

const identity = {
  attemptId: z.uuid(), artifactId: z.uuid(), revisionId: z.uuid(), leaseToken: z.uuid(),
  policyId: z.uuid(), planSha256: z.string().regex(/^[a-f0-9]{64}$/),
  maxBytes: z.number().int().min(1).max(STUDIO_EXPORT_PLAN_BYTES),
};
const version = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/);
export const studioExportState = z.discriminatedUnion('phase', [
  z.strictObject({ ...identity, phase: z.literal('reserved') }),
  z.strictObject({ ...identity, phase: z.literal('staged'), manifest: studioLargeMediaManifest }),
  z.strictObject({ ...identity, phase: z.literal('verified'), manifest: studioLargeMediaManifest, versionId: version }),
  z.strictObject({ ...identity, phase: z.literal('published'), manifest: studioLargeMediaManifest, versionId: version }),
]).refine(value => !('manifest' in value) || value.manifest.byteLength <= value.maxBytes);
export type StudioExportState = z.infer<typeof studioExportState>;

export function requireStudioExportTransition(before: StudioExportState, after: StudioExportState) {
  const a = studioExportState.parse(before), b = studioExportState.parse(after);
  const phases = ['reserved', 'staged', 'verified', 'published'];
  if (phases.indexOf(b.phase) !== phases.indexOf(a.phase) + 1 ||
      Object.keys(identity).some(key => a[key as keyof typeof identity] !== b[key as keyof typeof identity]) ||
      ('manifest' in a && (!('manifest' in b) || JSON.stringify(a.manifest) !== JSON.stringify(b.manifest))) ||
      ('versionId' in a && (!('versionId' in b) || a.versionId !== b.versionId))) {
    throw new Error('Studio export attempt changed.');
  }
  return b;
}
