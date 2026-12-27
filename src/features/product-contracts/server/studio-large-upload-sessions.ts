import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { StudioDirectUploadGrant } from '@/shared/infrastructure/studio-direct-upload';
import type { Database } from '@/shared/db';
import { externalIdentities, productContracts, productEngagements, projects, studioLargeUploadSessions, tenantMemberships } from '@/shared/db/schema';
import { assertStudioLargeMediaAllowance, studioLargeMediaManifest } from '@/shared/infrastructure/studio-large-media-plan';

import { productTerms, studioContractRole } from './terms';
import { readStudioUploadUsage } from './studio-upload-admission';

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

// The engagement lock is also taken by legacy upload admission. Both paths
// therefore serialize quota decisions against the same agreement.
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
  const allowance = terms.studioLargeMediaUploads;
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
          prior.manifestSha256 !== manifestSha256 || prior.status !== 'reserved' || prior.expiresAt <= now) throw unavailable();
      signal.throwIfAborted();
      return { id: prior.id, expiresAt: prior.expiresAt, manifestSha256 };
    }
    // Count legacy revisions and outstanding reservations together. Once
    // promotion exists, it must transfer the claim atomically to avoid double counting.
    const legacy = await readStudioUploadUsage(tx, access.tenantId, input.contractId);
    const [reserved] = await tx.select({
      bytes: sql<string>`coalesce(sum(${studioLargeUploadSessions.byteLength}), 0)::text`,
      files: sql<string>`count(*)::text`,
    }).from(studioLargeUploadSessions).where(and(eq(studioLargeUploadSessions.contractId, input.contractId),
      eq(studioLargeUploadSessions.tenantId, access.tenantId), eq(studioLargeUploadSessions.status, 'reserved')));
    assertStudioLargeMediaAllowance(input.manifest, {
      maxFileBytes: access.allowance.maxFileBytes, totalBytes: BigInt(access.allowance.totalBytes),
      maxFiles: access.allowance.maxFiles,
    }, { bytes: BigInt(legacy.bytes) + BigInt(reserved!.bytes), files: BigInt(legacy.files) + BigInt(reserved!.files) });
    signal.throwIfAborted();
    const expiresAt = new Date(Math.min(now.getTime() + SESSION_MS, access.endsAt.getTime()));
    const [session] = await tx.insert(studioLargeUploadSessions).values({
      contractId: input.contractId, tenantId: access.tenantId, projectId: input.projectId,
      operationSha256, manifestSha256, manifest: input.manifest, byteLength: input.manifest.byteLength, expiresAt,
    }).returning({ id: studioLargeUploadSessions.id });
    signal.throwIfAborted();
    return { id: session!.id, expiresAt, manifestSha256 };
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

