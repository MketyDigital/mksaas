import { and, asc, eq, isNull, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { createHash } from 'node:crypto';

import type { Database } from '@/shared/db';
import { externalIdentities, productContracts, productEngagements, projects, studioLargeUploadSessions, tenantMemberships } from '@/shared/db/schema';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import type { PrivateArtifact } from '@/shared/infrastructure/private-artifacts';
import type { StudioDirectUploadGrant } from '@/shared/infrastructure/studio-direct-upload';
import { assertStudioLargeMediaAllowance, studioLargeMediaManifest } from '@/shared/infrastructure/studio-large-media-plan';

import { readStudioUploadUsage, studioUploadPrefix } from './studio-upload-admission';
import { productTerms, studioContractRole } from './terms';

const inputSchema = z.strictObject({
  engagementId: z.uuid(), contractId: z.uuid(), projectId: z.uuid(), operationKey: z.uuid(),
  manifest: studioLargeMediaManifest,
});
const scopeSchema = inputSchema.omit({ manifest: true });
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const unavailable = () => new Error('Large media upload unavailable.');
const SESSION_MS = 24 * 60 * 60 * 1000;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Scope = z.infer<typeof scopeSchema>;

// Small-object and direct-media admission serialize one agreement allowance.
async function authorize(tx: Tx, userId: string, input: Scope, now: Date) {
  const [engagement] = await tx.select().from(productEngagements).where(and(
    eq(productEngagements.id, input.engagementId), eq(productEngagements.productKey, 'studio'))).for('update');
  if (!engagement) throw unavailable();
  const [agreement] = await tx.select().from(productContracts).where(and(
    eq(productContracts.id, input.contractId), eq(productContracts.engagementId, engagement.id)));
  const seats = await tx.select({ subject: externalIdentities.subject }).from(externalIdentities)
    .innerJoin(tenantMemberships, and(eq(tenantMemberships.userId, userId), eq(tenantMemberships.tenantId, engagement.tenantId)))
    .where(and(eq(externalIdentities.userId, userId), eq(externalIdentities.provider, 'zitadel'))).limit(2);
  const [project] = await tx.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.id, input.projectId), eq(projects.tenantId, engagement.tenantId)));
  if (!agreement || agreement.status !== 'active' || !agreement.acceptedAt || !agreement.provisionedAt ||
      agreement.startsAt > now || agreement.endsAt <= now || seats.length !== 1 || !project) throw unavailable();
  const terms = productTerms.parse(agreement.terms);
  const allowance = terms.studioUploads;
  if (!allowance || !studioContractRole(terms, seats[0]!.subject) ||
      !terms.studioProjectIds?.includes(project.id) || !terms.capabilities.includes('media-upload')) throw unavailable();
  return { tenantId: engagement.tenantId, allowance, endsAt: agreement.endsAt };
}

function operationHash(userId: string, key: string) {
  if (!userId || userId.length > 255) throw unavailable();
  return hash(['studio-large-upload-v1', userId, key]);
}

/** Reservation only. No storage credentials, artifact readiness or billing
 * event are issued. All consumers must reauthorize before accessing storage. */
export function createStudioLargeUploadSession(
  database: Database, userId: string, raw: unknown, signal: AbortSignal, now = new Date(),
) {
  if (process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED !== 'true') throw unavailable();
  const input = inputSchema.parse(raw);
  const operationSha256 = operationHash(userId, input.operationKey);
  const manifestSha256 = hash(input.manifest);
  signal.throwIfAborted();
  return database.transaction(async tx => {
    const access = await authorize(tx, userId, input, now);
    const [prior] = await tx.select().from(studioLargeUploadSessions).where(and(
      eq(studioLargeUploadSessions.contractId, input.contractId),
      eq(studioLargeUploadSessions.operationSha256, operationSha256)));
    if (prior) {
      if (prior.tenantId !== access.tenantId || prior.projectId !== input.projectId ||
          prior.manifestSha256 !== manifestSha256 || prior.status === 'released' || (prior.status === 'reserved' && prior.expiresAt <= now)) throw unavailable();
      signal.throwIfAborted();
      return { id: prior.id, expiresAt: prior.expiresAt, manifestSha256, status: prior.status, artifactId: prior.artifactId };
    }
    const usage = await readStudioUploadUsage(tx, access.tenantId, input.contractId);
    assertStudioLargeMediaAllowance(input.manifest, {
      maxFileBytes: access.allowance.maxFileBytes, totalBytes: BigInt(access.allowance.totalBytes),
      maxFiles: access.allowance.maxFiles,
    }, { bytes: BigInt(usage.bytes), files: BigInt(usage.files) });
    signal.throwIfAborted();
    const expiresAt = new Date(Math.min(now.getTime() + SESSION_MS, access.endsAt.getTime()));
    const [session] = await tx.insert(studioLargeUploadSessions).values({
      contractId: input.contractId, tenantId: access.tenantId, projectId: input.projectId,
      operationSha256, manifestSha256, manifest: input.manifest, byteLength: input.manifest.byteLength, expiresAt,
    }).returning({ id: studioLargeUploadSessions.id });
    signal.throwIfAborted();
    return { id: session!.id, expiresAt, manifestSha256, status: 'reserved' as const, artifactId: null };
  });
}

/** Only for the current reservation-only phase. Before issuing any storage
 * grants, replace this with a cleanup-confirmed release transition. */
export function releaseStudioLargeUploadReservation(
  database: Database, userId: string, raw: unknown, signal: AbortSignal, now = new Date(),
) {
  if (process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED !== 'true') throw unavailable();
  const input = scopeSchema.parse(raw);
  const operationSha256 = operationHash(userId, input.operationKey);
  signal.throwIfAborted();
  return database.transaction(async tx => {
    const access = await authorize(tx, userId, input, now);
    const [session] = await tx.select().from(studioLargeUploadSessions).where(and(
      eq(studioLargeUploadSessions.contractId, input.contractId), eq(studioLargeUploadSessions.tenantId, access.tenantId),
      eq(studioLargeUploadSessions.projectId, input.projectId), eq(studioLargeUploadSessions.operationSha256, operationSha256)));
    if (!session || session.grantExpiresAt) throw unavailable();
    await tx.update(studioLargeUploadSessions).set({ status: 'released', releasedAt: now }).where(and(
      eq(studioLargeUploadSessions.contractId, input.contractId), eq(studioLargeUploadSessions.tenantId, access.tenantId),
      eq(studioLargeUploadSessions.projectId, input.projectId), eq(studioLargeUploadSessions.operationSha256, operationSha256),
      eq(studioLargeUploadSessions.status, 'reserved')));
    signal.throwIfAborted();
  });
}


/** Persist a grant lease before returning any bearer URL. A failed second
 * authorization discards the signed URL. Leased reservations require verified
 * storage cleanup before release, even after their credentials expire. */
export async function issueStudioLargeUploadGrant(
  database: Database, userId: string, raw: unknown, sessionId: string,
  sign: (tenantId: string, sessionId: string, expiresAt: string, signal: AbortSignal) => Promise<StudioDirectUploadGrant>,
  signal: AbortSignal,
) {
  if (process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED !== 'true') throw unavailable();
  const input = scopeSchema.parse(raw);
  if (!z.uuid().safeParse(sessionId).success) throw unavailable();
  const operationSha256 = operationHash(userId, input.operationKey);
  async function check(tx: Tx, now: Date) {
    const access = await authorize(tx, userId, input, now);
    const [session] = await tx.select().from(studioLargeUploadSessions).where(and(
      eq(studioLargeUploadSessions.id, sessionId), eq(studioLargeUploadSessions.contractId, input.contractId),
      eq(studioLargeUploadSessions.tenantId, access.tenantId), eq(studioLargeUploadSessions.projectId, input.projectId),
      eq(studioLargeUploadSessions.operationSha256, operationSha256), eq(studioLargeUploadSessions.status, 'reserved')));
    if (!session || session.expiresAt <= now) throw unavailable();
    return { access, session };
  }
  signal.throwIfAborted();
  const { access, session } = await database.transaction(tx => check(tx, new Date()));
  const expiresAt = new Date(Math.floor(Math.min(Date.now() + 10 * 60_000, session.expiresAt.getTime()) / 1000) * 1000).toISOString();
  if (Date.parse(expiresAt) <= Date.now()) throw unavailable();
  const grant = await sign(access.tenantId, sessionId, expiresAt, signal);
  if (grant.sessionId !== sessionId || grant.expiresAt !== expiresAt) throw unavailable();
  signal.throwIfAborted();
  await database.transaction(async tx => {
    const { session: current } = await check(tx, new Date());
    if (Date.parse(expiresAt) <= Date.now() || Date.parse(expiresAt) > current.expiresAt.getTime()) throw unavailable();
    const until = new Date(Math.max(Date.parse(expiresAt), current.grantExpiresAt?.getTime() ?? 0));
    await tx.update(studioLargeUploadSessions).set({ grantExpiresAt: until }).where(eq(studioLargeUploadSessions.id, sessionId));
    signal.throwIfAborted();
  });
  signal.throwIfAborted();
  return grant;
}


const sealSchema = scopeSchema.extend({ sessionId: z.uuid() });

/** Transfer one reserved allowance claim into the immutable artifact index.
 * Sealing does not establish storage integrity or make an artifact ready. */
export async function sealStudioLargeUpload(database: Database, userId: string, raw: unknown, signal: AbortSignal, now = new Date()) {
  if (process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED !== 'true') throw unavailable();
  const input = sealSchema.parse(raw);
  const operationSha256 = operationHash(userId, input.operationKey);
  return database.transaction(async tx => {
    signal.throwIfAborted();
    const access = await authorize(tx, userId, input, now);
    const [session] = await tx.select().from(studioLargeUploadSessions).where(and(
      eq(studioLargeUploadSessions.id, input.sessionId), eq(studioLargeUploadSessions.contractId, input.contractId),
      eq(studioLargeUploadSessions.tenantId, access.tenantId), eq(studioLargeUploadSessions.projectId, input.projectId),
      eq(studioLargeUploadSessions.operationSha256, operationSha256)));
    if (!session || session.status === 'released') throw unavailable();
    if (session.status === 'sealed' || session.status === 'promoted') {
      if (!session.artifactId || session.sealedBy !== userId) throw unavailable();
      return { sessionId: session.id, artifactId: session.artifactId, status: session.status };
    }
    if (session.status !== 'reserved' || !session.grantExpiresAt || session.expiresAt <= now) throw unavailable();
    const manifest = studioLargeMediaManifest.parse(session.manifest);
    if (hash(manifest) !== session.manifestSha256 || manifest.byteLength !== session.byteLength ||
        manifest.byteLength > access.allowance.maxFileBytes) throw unavailable();
    const scope = { product: 'studio' as const, tenantId: session.tenantId, projectId: session.projectId };
    const artifact = await createPostgresArtifactIndex(tx).reserveOutput({
      ...scope, idempotencyKey: studioUploadPrefix(input.contractId) + operationSha256 + '-' + session.manifestSha256 + '-direct',
    }, { storage: 'azure-blob', contentType: manifest.contentType, byteLength: manifest.byteLength, sha256: manifest.sha256 }, signal);
    const [changed] = await tx.update(studioLargeUploadSessions).set({
      status: 'sealed', artifactId: artifact.revision.artifactId, sealedBy: userId,
    }).where(and(eq(studioLargeUploadSessions.id, session.id), eq(studioLargeUploadSessions.status, 'reserved'))).returning({ id: studioLargeUploadSessions.id });
    if (!changed) throw unavailable();
    signal.throwIfAborted();
    return { sessionId: session.id, artifactId: artifact.revision.artifactId, status: 'sealed' as const };
  });
}

type PromotionInput = { sessionId: string; artifact: PrivateArtifact; manifest: z.infer<typeof studioLargeMediaManifest> };
type PromotionCheck = (input: PromotionInput & { writeExpiresAt: Date }, signal: AbortSignal) => Promise<boolean>;

/** The promotion adapter must verify source and immutable destination bytes. */
export function finalizeNextStudioLargeUpload(
  database: Database,
  promote: (input: PromotionInput & { writeExpiresAt: Date }, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
) {
  return settleNextStudioLargeUpload(database, async (input, taskSignal) => {
    await promote(input, taskSignal);
    return true;
  }, signal, false);
}

/** Exhausted promotions may be finalized from verified existing bytes only. */
export function recoverNextStudioLargeUpload(database: Database, verify: PromotionCheck, signal: AbortSignal) {
  if (process.env.MKETY_STUDIO_SEALED_RECOVERY_ENABLED !== 'true') return Promise.resolve(false);
  return settleNextStudioLargeUpload(database, verify, signal, true);
}

async function settleNextStudioLargeUpload(database: Database, verify: PromotionCheck, signal: AbortSignal, recovery: boolean) {
  signal.throwIfAborted();
  const now = new Date();
  const [candidate] = await database.select({
    id: studioLargeUploadSessions.id, engagementId: productContracts.engagementId,
  }).from(studioLargeUploadSessions).innerJoin(productContracts, eq(productContracts.id, studioLargeUploadSessions.contractId))
    .where(and(eq(studioLargeUploadSessions.status, 'sealed'),
      or(isNull(studioLargeUploadSessions.leaseExpiresAt), lte(studioLargeUploadSessions.leaseExpiresAt, now)),
      recovery ? eq(studioLargeUploadSessions.promotionAttempts, 3) : lte(studioLargeUploadSessions.promotionAttempts, 2)))
    .orderBy(...(recovery ? [asc(studioLargeUploadSessions.leaseExpiresAt)] : []), asc(studioLargeUploadSessions.createdAt)).limit(1);
  if (!candidate) return false;
  const { engagementId } = candidate;
  const leaseToken = crypto.randomUUID();
  async function authorizedArtifact(tx: Tx, session: typeof studioLargeUploadSessions.$inferSelect) {
    if (!session.sealedBy || !session.artifactId) throw unavailable();
    const access = await authorize(tx, session.sealedBy, {
      engagementId, contractId: session.contractId, projectId: session.projectId, operationKey: session.id,
    }, new Date());
    const manifest = studioLargeMediaManifest.parse(session.manifest);
    if (hash(manifest) !== session.manifestSha256 || manifest.byteLength !== session.byteLength ||
        manifest.byteLength > access.allowance.maxFileBytes || access.tenantId !== session.tenantId) throw unavailable();
    const scope = { product: 'studio' as const, tenantId: session.tenantId, projectId: session.projectId };
    const artifact = await createPostgresArtifactIndex(tx).findUpload(scope, session.artifactId, signal);
    if (!artifact || artifact.storage !== 'azure-blob' || artifact.contentType !== manifest.contentType ||
        artifact.sha256 !== manifest.sha256 || artifact.byteLength !== manifest.byteLength) throw unavailable();
    return { artifact, manifest };
  }
  const claim = await database.transaction(async tx => {
    const [engagement] = await tx.select().from(productEngagements).where(eq(productEngagements.id, candidate.engagementId)).for('update');
    if (!engagement) throw unavailable();
    const [session] = await tx.select().from(studioLargeUploadSessions).where(eq(studioLargeUploadSessions.id, candidate.id));
    if (!session || session.status !== 'sealed' || !session.artifactId || !session.sealedBy ||
        engagement.tenantId !== session.tenantId || (recovery ? session.promotionAttempts !== 3 : session.promotionAttempts >= 3) ||
        (session.leaseExpiresAt && session.leaseExpiresAt > new Date())) return null;
    // Recovery persists the probe lease before validation so a blocked candidate cannot monopolize the sweep.
    const validated = recovery ? null : await authorizedArtifact(tx, session);
    const leaseExpiresAt = new Date(Date.now() + 15 * 60_000);
    await tx.update(studioLargeUploadSessions).set({ leaseToken, leaseExpiresAt,
      promotionAttempts: recovery ? session.promotionAttempts : session.promotionAttempts + 1 })
      .where(eq(studioLargeUploadSessions.id, session.id));
    signal.throwIfAborted();
    return { session, validated, leaseExpiresAt };
  });
  if (!claim) return false;
  const { session, leaseExpiresAt } = claim;
  const { artifact, manifest } = claim.validated ?? await database.transaction(tx => authorizedArtifact(tx, session));
  if (!await verify({ sessionId: session.id, artifact, manifest, writeExpiresAt: leaseExpiresAt }, signal)) return false;
  signal.throwIfAborted();
  await database.transaction(async tx => {
    const access = await authorize(tx, session.sealedBy!, {
      engagementId, contractId: session.contractId, projectId: session.projectId, operationKey: session.id,
    }, new Date());
    if (access.tenantId !== session.tenantId || manifest.byteLength > access.allowance.maxFileBytes) throw unavailable();
    const [current] = await tx.select().from(studioLargeUploadSessions).where(eq(studioLargeUploadSessions.id, session.id)).for('update');
    if (!current || current.status !== 'sealed' || current.leaseToken !== leaseToken ||
        !current.leaseExpiresAt || current.leaseExpiresAt <= new Date() || current.artifactId !== artifact.revision.artifactId) throw unavailable();
    await createPostgresArtifactIndex(tx).markReady(artifact, signal);
    await tx.update(studioLargeUploadSessions).set({ status: 'promoted', leaseToken: null, leaseExpiresAt: null })
      .where(and(eq(studioLargeUploadSessions.id, session.id), eq(studioLargeUploadSessions.leaseToken, leaseToken)));
    signal.throwIfAborted();
  });
  return true;
}

/** Release abandoned reservations only after the grant and session have
 * expired, plus a drain window, and the staging adapter confirms absence.
 * Promoted artifacts are never deleted by this worker. Failed sealed
 * sessions retain the immutable artifact claim for separate reconciliation. */
export async function cleanupNextStudioLargeUpload(
  database: Database,
  cleanup: (target: { tenantId: string; sessionId: string }, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
  now = new Date(),
) {
  const cutoff = new Date(now.getTime() - 60 * 60_000);
  const [candidate] = await database.select({
    session: studioLargeUploadSessions, engagementId: productContracts.engagementId,
  }).from(studioLargeUploadSessions).innerJoin(productContracts, eq(productContracts.id, studioLargeUploadSessions.contractId))
    .where(and(isNull(studioLargeUploadSessions.stagingCleanedAt),
      or(isNull(studioLargeUploadSessions.grantExpiresAt), lte(studioLargeUploadSessions.grantExpiresAt, cutoff)),
      or(and(eq(studioLargeUploadSessions.status, 'reserved'), lte(studioLargeUploadSessions.expiresAt, cutoff)),
        eq(studioLargeUploadSessions.status, 'promoted'))))
    .orderBy(asc(studioLargeUploadSessions.createdAt)).limit(1);
  if (!candidate) return false;
  const { session } = candidate;
  signal.throwIfAborted();
  if (session.grantExpiresAt) await cleanup({ tenantId: session.tenantId, sessionId: session.id }, signal);
  signal.throwIfAborted();
  return database.transaction(async tx => {
    const [engagement] = await tx.select().from(productEngagements).where(eq(productEngagements.id, candidate.engagementId)).for('update');
    if (!engagement || engagement.tenantId !== session.tenantId) throw unavailable();
    const [current] = await tx.select().from(studioLargeUploadSessions).where(eq(studioLargeUploadSessions.id, session.id));
    if (!current || current.stagingCleanedAt || current.status !== session.status ||
        (current.grantExpiresAt && current.grantExpiresAt > cutoff) ||
        (current.status === 'reserved' && current.expiresAt > cutoff)) return false;
    await tx.update(studioLargeUploadSessions).set(current.status === 'reserved'
      ? { status: 'released', releasedAt: now, stagingCleanedAt: now }
      : { stagingCleanedAt: now }).where(eq(studioLargeUploadSessions.id, session.id));
    signal.throwIfAborted();
    return true;
  });
}
