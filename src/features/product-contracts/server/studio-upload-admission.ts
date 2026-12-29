import { and, eq, like, or, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { externalIdentities, privateArtifactRevisions, productContracts, productEngagements, projects, studioLargeUploadSessions, tenantMemberships } from '@/shared/db/schema';
import { CLIENT_UPLOAD_KEY_PREFIX } from '@/shared/infrastructure/private-artifact-content';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import { studioDirectMediaEnabled } from '@/shared/infrastructure/studio-direct-upload';
import { STUDIO_EXTENDED_UPLOAD_BYTES, STUDIO_LARGE_UPLOAD_BYTES, studioResumableUploadByteLimit, studioUploadByteLimit } from '@/shared/infrastructure/studio-upload-limits';
import { studioUploadManifest } from '@/shared/infrastructure/studio-upload-manifest';

import { productTerms, studioContractRole } from './terms';

const id = z.uuid();
const uploadInput = z.strictObject({
  contractId: id, engagementId: id, projectId: id, operationKey: id,
  byteLength: z.number().int().min(1).max(STUDIO_LARGE_UPLOAD_BYTES), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  contentType: z.enum(['image/png', 'audio/wav', 'audio/mpeg', 'audio/flac', 'video/mp4']),
  chunkSha256: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(48).optional(),
});
export const studioUploadPrefix = (contractId: string) => CLIENT_UPLOAD_KEY_PREFIX + 'studio-' + id.parse(contractId) + '-';

type DbRead = Pick<Database, 'select'>;
export async function readStudioUploadUsage(database: DbRead, tenantId: string, contractId: string) {
  const [usage] = await database.select({
    bytes: sql<string>`coalesce(sum(${privateArtifactRevisions.byteLength}), 0)::text`,
    files: sql<string>`count(*)::text`,
  }).from(privateArtifactRevisions).where(and(eq(privateArtifactRevisions.tenantId, tenantId),
    eq(privateArtifactRevisions.product, 'studio'), like(privateArtifactRevisions.idempotencyKey, studioUploadPrefix(contractId) + '%'),
    sql`NOT EXISTS (SELECT 1 FROM ${studioLargeUploadSessions} WHERE
      ${studioLargeUploadSessions.contractId} = ${contractId} AND
      ${studioLargeUploadSessions.tenantId} = ${privateArtifactRevisions.tenantId} AND
      ${studioLargeUploadSessions.projectId} = ${privateArtifactRevisions.projectId} AND
      ${studioLargeUploadSessions.status} = 'released' AND
      ${studioLargeUploadSessions.stagingCleanedAt} IS NOT NULL AND
      ${studioLargeUploadSessions.terminalRelease}->'proof'->>'artifactId' = ${privateArtifactRevisions.artifactId}::text AND
      ${studioLargeUploadSessions.terminalRelease}->'proof'->>'revisionId' = ${privateArtifactRevisions.revisionId}::text AND
      ${privateArtifactRevisions.retiredAt} IS NOT NULL AND ${privateArtifactRevisions.readyAt} IS NULL AND
      ${privateArtifactRevisions.retirementReview}->>'kind' = 'studio-terminal-upload-release-v1')`));
  const [pending] = await database.select({
    bytes: sql<string>`coalesce(sum(${studioLargeUploadSessions.byteLength}), 0)::text`,
    files: sql<string>`count(*)::text`,
  }).from(studioLargeUploadSessions).where(and(eq(studioLargeUploadSessions.contractId, contractId),
    eq(studioLargeUploadSessions.tenantId, tenantId), eq(studioLargeUploadSessions.status, 'reserved')));
  return { bytes: (BigInt(usage!.bytes) + BigInt(pending!.bytes)).toString(), files: (BigInt(usage!.files) + BigInt(pending!.files)).toString() };
}

/** One agreement-version volume allowance, not a global spend cap. Use the
 * existing immutable revision index as a pessimistic claim ledger. Pending
 * and retired revisions count; a retry with identical bytes reuses its claim.
 * No storage access until the transaction commits. */
export function reserveStudioUpload(database: Database, userId: string, raw: unknown, signal: AbortSignal, now = new Date()) {
  const input = uploadInput.parse(raw);
  signal.throwIfAborted();
  if (input.contentType === 'video/mp4' && studioDirectMediaEnabled()) throw new Error('Use direct Studio media upload.');
  if (input.byteLength > (input.chunkSha256 ? studioResumableUploadByteLimit() : studioUploadByteLimit()) ||
      (input.byteLength > STUDIO_EXTENDED_UPLOAD_BYTES && input.contentType !== 'video/mp4')) throw new Error('Upload unavailable.');
  const manifest = input.chunkSha256 === undefined ? undefined : studioUploadManifest.parse({
    byteLength: input.byteLength, sha256: input.sha256, chunkSha256: input.chunkSha256,
  });
  if (manifest && process.env.MKETY_STUDIO_RESUMABLE_UPLOADS_ENABLED !== 'true') throw new Error('Upload unavailable.');
  if(input.contentType==='video/mp4' && process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED!=='true')throw new Error('Video upload unavailable.');
  return database.transaction(async (tx) => {
    const [engagement] = await tx.select().from(productEngagements)
      .where(and(eq(productEngagements.id, input.engagementId), eq(productEngagements.productKey, 'studio'))).for('update');
    if (!engagement) throw new Error('Upload unavailable.');
    const [agreement] = await tx.select().from(productContracts).where(and(eq(productContracts.id, input.contractId),
      eq(productContracts.engagementId, engagement.id)));
    const seats = await tx.select({ subject: externalIdentities.subject }).from(externalIdentities)
      .innerJoin(tenantMemberships, and(eq(tenantMemberships.userId, userId), eq(tenantMemberships.tenantId, engagement.tenantId)))
      .where(and(eq(externalIdentities.userId, userId), eq(externalIdentities.provider, 'zitadel'))).limit(2);
    const [project] = await tx.select({ id: projects.id }).from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.tenantId, engagement.tenantId)));
    if (!agreement || agreement.status !== 'active' || !agreement.acceptedAt || !agreement.provisionedAt ||
      agreement.startsAt > now || agreement.endsAt <= now || seats.length !== 1 || !project) throw new Error('Upload unavailable.');
    const terms = productTerms.parse(agreement.terms);
    const allowance = terms.studioUploads;
    if (!allowance || !studioContractRole(terms, seats[0]!.subject) || !terms.studioProjectIds?.includes(project.id) ||
      !terms.capabilities.includes('media-upload') || input.byteLength > allowance.maxFileBytes) throw new Error('Upload unavailable.');
    const operation = 'studio-' + agreement.id + '-' + createHash('sha256').update(JSON.stringify([userId, input.operationKey])).digest('hex');
    // Pin the ordered manifest in the existing immutable request identity. The
    // engagement lock prevents another manifest or single-upload mode from
    // claiming the same operation. No new schema or unbounded block IDs.
    const key = operation + (manifest ? '-' + createHash('sha256').update(JSON.stringify(manifest.chunkSha256)).digest('hex') : '');
    const indexedKey = CLIENT_UPLOAD_KEY_PREFIX + key;
    const scope = { product: 'studio' as const, tenantId: engagement.tenantId, projectId: project.id };
    const previous = await tx.select().from(privateArtifactRevisions).where(and(eq(privateArtifactRevisions.tenantId, scope.tenantId),
      eq(privateArtifactRevisions.product, 'studio'), or(
        eq(privateArtifactRevisions.idempotencyKey, CLIENT_UPLOAD_KEY_PREFIX + operation),
        like(privateArtifactRevisions.idempotencyKey, CLIENT_UPLOAD_KEY_PREFIX + operation + '-%')))).limit(2);
    if (previous.length > 1) throw new Error('Upload operation conflict.');
    const [prior] = previous;
    if (prior) {
      if (prior.idempotencyKey !== indexedKey || prior.projectId !== project.id || prior.retiredAt || prior.storage !== 'azure-blob' ||
        prior.byteLength !== input.byteLength || prior.sha256 !== input.sha256 || prior.contentType !== input.contentType) throw new Error('Upload operation conflict.');
    } else {
      const usage = await readStudioUploadUsage(tx, scope.tenantId, agreement.id);
      if (BigInt(usage.bytes) + BigInt(input.byteLength) > BigInt(allowance.totalBytes) ||
        BigInt(usage.files) + 1n > BigInt(allowance.maxFiles)) throw new Error('Upload allowance exhausted.');
    }
    const metadata = { storage: 'azure-blob' as const, byteLength: input.byteLength, sha256: input.sha256, contentType: input.contentType };
    const artifact = await createPostgresArtifactIndex(tx).reserveOutput({ ...scope, idempotencyKey: indexedKey }, metadata, signal);
    return { scope, contract: { productKey: 'studio' as const, tenantId: scope.tenantId, engagementId: engagement.id },
      contractId: agreement.id, rateVersion: terms.rateVersion, key, metadata, artifactId: artifact.revision.artifactId,
      artifact, alreadyReady: Boolean(prior?.readyAt) };
  });
}

