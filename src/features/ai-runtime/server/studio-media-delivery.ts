import { type createPrivateArtifactContent, MAX_PRIVATE_MEDIA_BYTES } from '@/shared/infrastructure/private-artifact-content';
import type { ArtifactScope } from '@/shared/infrastructure/private-artifacts';

type Content = Pick<ReturnType<typeof createPrivateArtifactContent>, 'resolve' | 'read'> &
  Partial<Pick<ReturnType<typeof createPrivateArtifactContent>, 'openLargeStudioStream'>>;

/** Explicit media-delivery grant, independent of generation/reuse. Recheck
 * immediately after byte verification; do not issue a bearer URL that outlives
 * revocation. No new generation or commercial claim is performed here.
 */
export async function deliverStudioMedia(input: {
  scope: ArtifactScope; artifactId: string; signal: AbortSignal;
  content: Content; authorize(): Promise<void>;
}) {
  if (input.scope.product !== 'studio') throw new Error('Studio media unavailable.');
  input.signal.throwIfAborted();
  await input.authorize();
  const artifact = await input.content.resolve(input.scope, input.artifactId, input.signal);
  if (artifact.revision.product !== 'studio' || artifact.revision.tenantId !== input.scope.tenantId ||
    artifact.revision.projectId !== input.scope.projectId || artifact.revision.artifactId !== input.artifactId ||
    (!['image/png', 'audio/wav', 'audio/mpeg'].includes(artifact.contentType) && !(artifact.contentType === 'video/mp4' && process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED === 'true'))) throw new Error('Studio media unavailable.');
  if (artifact.byteLength > MAX_PRIVATE_MEDIA_BYTES) {
    if (!input.content.openLargeStudioStream || process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED !== 'true' || artifact.contentType !== 'video/mp4') throw new Error('Studio media unavailable.');
    const stream = await input.content.openLargeStudioStream(artifact, input.signal);
    try {
      await input.authorize(); input.signal.throwIfAborted();
      return { stream, byteLength: artifact.byteLength, contentType: artifact.contentType };
    } catch (error) { await stream.cancel().catch(() => {}); throw error; }
  }
  const bytes = await input.content.read(artifact, MAX_PRIVATE_MEDIA_BYTES, input.signal);
  await input.authorize();
  input.signal.throwIfAborted();
  return { bytes, contentType: artifact.contentType };
}
