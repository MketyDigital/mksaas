import { createHash } from 'node:crypto';
import { z } from 'zod';

import { videoIndexScopeSchema } from './video-index-lifecycle';

const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const requestSchema = z.strictObject({
  tenantId: id,
  projectId: id,
  contractId: id,
  artifactId: id,
});
const revisionSchema = z.strictObject({
  revisionId: id,
  rightsDecisionId: id,
  sha256: digest,
  byteLength: z.number().int().positive().max(24_000_000),
  contentType: z.enum(['video/mp4', 'audio/wav']),
});
const inspectionSchema = z.strictObject({
  durationMs: z.number().int().positive().max(1_800_000),
  preset: z.enum(['standard-video', 'standard-audio']),
  version: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/).optional(),
});
type Request = z.infer<typeof requestSchema>;
type Revision = z.infer<typeof revisionSchema>;

export type VideoIndexSourceDependencies = {
  version: string;
  /** Enforce active contract, project membership and video-analysis rights. */
  authorize(input: Request): Promise<void>;
  /** Return the current revision and approved rights decision from server records. */
  resolveRevision(input: Request, signal: AbortSignal): Promise<unknown | null>;
  /** Read only the exact server-resolved immutable revision from private storage. */
  readRevision(input: Request & Revision, signal: AbortSignal): Promise<Uint8Array>;
  /** Run in the isolated CPU worker; never accept customer supplied duration or preset. */
  inspect(bytes: Uint8Array, contentType: Revision['contentType'], signal: AbortSignal): Promise<unknown>;
};

/** Derive an Indexer cache scope from active server authorization, a reviewed
 * immutable revision, checksum-verified private bytes and FFprobe metadata.
 * Customer input can identify the requested artifact, but cannot supply cache
 * identity fields, media duration, preset, digest, or rights-decision ID.
 */
export function createVideoIndexSourceResolver(dependencies: VideoIndexSourceDependencies) {
  return async (raw: unknown, signal: AbortSignal) => {
    const input = requestSchema.parse(raw);
    signal.throwIfAborted();
    await dependencies.authorize(input);
    signal.throwIfAborted();

    const rawRevision = await dependencies.resolveRevision(input, signal);
    if (rawRevision === null) throw new Error('Authorized video source unavailable.');
    const revision = revisionSchema.parse(rawRevision);
    const bytes = await dependencies.readRevision({ ...input, ...revision }, signal);
    if (bytes.byteLength !== revision.byteLength ||
        createHash('sha256').update(bytes).digest('hex') !== revision.sha256) {
      throw new Error('Video source integrity check failed.');
    }

    const inspected = inspectionSchema.parse(await dependencies.inspect(bytes, revision.contentType, signal));
    const expectedPreset = revision.contentType === 'audio/wav' ? 'standard-audio' : 'standard-video';
    if (inspected.preset !== expectedPreset) throw new Error('Video source preset mismatch.');

    await dependencies.authorize(input);
    signal.throwIfAborted();
    return videoIndexScopeSchema.parse({
      product: 'studio',
      tenantId: input.tenantId,
      projectId: input.projectId,
      contractId: input.contractId,
      artifactId: input.artifactId,
      revisionId: revision.revisionId,
      rightsDecisionId: revision.rightsDecisionId,
      sourceSha256: revision.sha256,
      sourceDurationMs: inspected.durationMs,
      preset: inspected.preset,
      version: dependencies.version,
    });
  };
}
