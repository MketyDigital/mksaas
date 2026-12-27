import { and, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContracts, productEngagements, sharedJobs, studioArtifactRights, studioLargeUploadSessions } from '@/shared/db/schema';
import { inspectAzureStudioPromotion } from '@/shared/infrastructure/azure-studio-promotion';
import { cleanupAzureStudioStaging } from '@/shared/infrastructure/azure-studio-staging-cleanup';
import { studioLargeMediaManifest } from '@/shared/infrastructure/studio-large-media-plan';

import { verifyStudioTerminalUploadProof } from './studio-terminal-upload-evidence';
import { studioUploadPrefix } from './studio-upload-admission';

const unavailable = () => new Error('Terminal Studio upload release unavailable.');

/** Trusted private operator path only. The engagement lock prevents a new
 * promotion claim during verification. Never delete the canonical object.
 * A signed writer fence and positive absence on both active block reads are
 * required; a failed read, soft-delete or expired lease alone is not proof. */
export async function releaseTerminalStudioUpload(input: {
  database: Database; payload: Uint8Array; signature: Uint8Array; publicKey: Uint8Array;
  getReadToken(signal: AbortSignal): Promise<string>; getCleanupToken(signal: AbortSignal): Promise<string>;
  signal: AbortSignal; fetcher?: typeof fetch;
}) {
  if (process.env.MKETY_STUDIO_TERMINAL_UPLOAD_RELEASE_ENABLED !== 'true') throw unavailable();
  const { database, signal } = input;
  const evidence = verifyStudioTerminalUploadProof({ ...input,
    keySha256: process.env.MKETY_STUDIO_TERMINAL_RELEASE_KEY_SHA256 ?? '', now: new Date() });
  const { proof } = evidence;
  if (proof.account !== process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT ||
      proof.artifactContainer !== process.env.MKETY_SHARED_JOB_BLOB_CONTAINER ||
      proof.stagingContainer !== process.env.MKETY_STUDIO_STAGING_CONTAINER) throw unavailable();
  signal.throwIfAborted();
  return database.transaction(async tx => {
    const [agreement] = await tx.select({ engagement: productEngagements }).from(productContracts)
      .innerJoin(productEngagements, eq(productContracts.engagementId, productEngagements.id))
      .where(and(eq(productContracts.id, proof.contractId), eq(productEngagements.tenantId, proof.tenantId),
        eq(productEngagements.productKey, 'studio'))).for('update');
    if (!agreement) throw unavailable();
    const [session] = await tx.select().from(studioLargeUploadSessions).where(and(eq(studioLargeUploadSessions.id, proof.sessionId),
      eq(studioLargeUploadSessions.tenantId, proof.tenantId), eq(studioLargeUploadSessions.projectId, proof.projectId),
      eq(studioLargeUploadSessions.contractId, proof.contractId))).for('update');
    if (!session) throw unavailable();
    if (session.status === 'released' && session.terminalRelease?.evidenceSha256 === evidence.evidenceSha256) return { state: 'released' as const };
    if (session.status !== 'sealed' || session.promotionAttempts !== 3 || session.artifactId !== proof.artifactId ||
        session.manifestSha256 !== proof.manifestSha256 || session.leaseToken !== proof.leaseToken ||
        session.leaseExpiresAt?.toISOString() !== proof.leaseExpiresAt ||
        session.grantExpiresAt?.toISOString() !== proof.grantExpiresAt ||
        session.expiresAt.toISOString() !== proof.sessionExpiresAt || session.terminalRelease) throw unavailable();
    const manifest = studioLargeMediaManifest.parse(session.manifest);
    if (createHash('sha256').update(JSON.stringify(manifest)).digest('hex') !== proof.manifestSha256 ||
        manifest.sha256 !== proof.outputSha256 || manifest.byteLength !== session.byteLength) throw unavailable();
    const [row] = await tx.select().from(privateArtifactRevisions).where(and(
      eq(privateArtifactRevisions.artifactId, proof.artifactId), eq(privateArtifactRevisions.revisionId, proof.revisionId),
      eq(privateArtifactRevisions.tenantId, proof.tenantId), eq(privateArtifactRevisions.projectId, proof.projectId),
      eq(privateArtifactRevisions.product, 'studio'))).for('update');
    if (!row || row.readyAt || row.retiredAt || row.retirementReview || row.storageDeleteAcceptedAt ||
        row.storage !== 'azure-blob' || row.contentType !== 'video/mp4' || row.sha256 !== proof.outputSha256 ||
        row.byteLength !== manifest.byteLength ||
        row.idempotencyKey !== studioUploadPrefix(proof.contractId) + session.operationSha256 + '-' + session.manifestSha256 + '-direct') throw unavailable();
    const [grant] = await tx.select({ id: studioArtifactRights.id }).from(studioArtifactRights)
      .where(eq(studioArtifactRights.artifactId, proof.artifactId)).limit(1);
    const [dependency] = await tx.select({ id: sharedJobs.id }).from(sharedJobs)
      .where(sql`${sharedJobs.inputs} @> ${JSON.stringify({ artifacts: [{ artifactId: proof.artifactId }] })}::jsonb`).limit(1);
    if (grant || dependency) throw unavailable();
    const artifact = { revision: { product: 'studio' as const, tenantId: proof.tenantId, projectId: proof.projectId,
      artifactId: proof.artifactId, revisionId: proof.revisionId }, storage: 'azure-blob' as const,
      sha256: row.sha256, byteLength: row.byteLength, contentType: row.contentType };
    const inspect = () => inspectAzureStudioPromotion({ account: proof.account, artifactContainer: proof.artifactContainer,
      artifact, manifest, getStorageToken: input.getReadToken, fetcher: input.fetcher }, signal);
    if (await inspect() !== 'blob-not-found-on-both-reads') throw unavailable();
    await cleanupAzureStudioStaging({ account: proof.account, stagingContainer: proof.stagingContainer,
      artifactContainer: proof.artifactContainer, tenantId: proof.tenantId, sessionId: proof.sessionId,
      getStorageToken: input.getCleanupToken, fetcher: input.fetcher }, signal);
    if (await inspect() !== 'blob-not-found-on-both-reads') throw unavailable();
    signal.throwIfAborted();
    if (process.env.MKETY_STUDIO_TERMINAL_UPLOAD_RELEASE_ENABLED !== 'true') throw unavailable();
    const now = new Date();
    await tx.update(privateArtifactRevisions).set({ retiredAt: now, retirementReview: {
      kind: proof.kind, sessionId: proof.sessionId, evidenceSha256: evidence.evidenceSha256,
    } }).where(eq(privateArtifactRevisions.artifactId, proof.artifactId));
    await tx.update(studioLargeUploadSessions).set({ status: 'released', releasedAt: now, stagingCleanedAt: now,
      terminalRelease: evidence, artifactId: null, sealedBy: null, leaseToken: null, leaseExpiresAt: null })
      .where(eq(studioLargeUploadSessions.id, proof.sessionId));
    signal.throwIfAborted();
    return { state: 'released' as const };
  });
}
