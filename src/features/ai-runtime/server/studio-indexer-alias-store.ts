import { and, eq, gt, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';

import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContracts, productEngagements, studioIndexerAliases, studioLargeUploadSessions } from '@/shared/db/schema';
import { prepareStudioIndexerBlobSource, type StudioIndexerBlobSource, studioIndexerBlobUrl } from '@/shared/infrastructure/studio-indexer-blob-source';
import { STUDIO_MANAGED_ANALYSIS_BYTES, STUDIO_MULTIPART_ANALYSIS_BYTES, studioAnalysisSourceSchema, studioManagedAnalysisEnabled } from '@/shared/media/studio-analysis-limits';

const uuid = z.uuid();
const approvedSource = z.strictObject({
  ...studioAnalysisSourceSchema.shape,
  tenantId: uuid, projectId: uuid, contractId: uuid,
  contentType: z.literal('video/mp4'),
  byteLength: z.number().int().gt(STUDIO_MULTIPART_ANALYSIS_BYTES).max(STUDIO_MANAGED_ANALYSIS_BYTES),
});
const aliasSource = approvedSource.extend({
  uploadSessionId: uuid, manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const containerName = z.string().regex(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/);
const storageConfig = z.strictObject({ account: z.string().regex(/^[a-z0-9]{3,24}$/),
  container: containerName, canonicalContainer: containerName,
}).refine(value => value.container !== value.canonicalContainer);
export function configuredStudioIndexerAliasStorage() {
  const result = storageConfig.safeParse({ account: process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT,
    container: process.env.MKETY_STUDIO_INDEXER_ALIAS_CONTAINER, canonicalContainer: process.env.MKETY_SHARED_JOB_BLOB_CONTAINER });
  return result.success ? result.data : null;
}

const claimSchema = z.strictObject({ id: uuid, attemptId: uuid });
const clock = sql`clock_timestamp()`;
const unavailable = () => new Error('Studio Indexer alias unavailable.');

type Source = z.infer<typeof aliasSource>;
type Reader = Pick<Database, 'select'>;
type Claim = z.infer<typeof claimSchema>;

function revision(source: Source) {
  return { product: 'studio' as const, tenantId: source.tenantId, projectId: source.projectId,
    artifactId: source.artifactId, revisionId: source.revisionId };
}

/** Internal capacity and proof ledger. Expiry fences proof publication, not Azure writes. */
export function createStudioIndexerAliasStore(input: {
  database: Database;
  storage: z.infer<typeof storageConfig>;
  authorizeCurrentScope(scope: { tenantId: string; projectId: string; contractId: string }, signal: AbortSignal): Promise<void>;
  /** Reservation-only authority for the authenticated app; no Azure credentials. */
  reservationCapacityBytes?: bigint;
  writer?: {
    capacityBytes: bigint;
    getStorageToken(signal: AbortSignal): Promise<string>;
    getCanonicalReadToken(signal: AbortSignal): Promise<string>;
    fetcher?: typeof fetch;
  };
}) {
  const storage = storageConfig.parse(input.storage);
  const { database } = input;
  const table = studioIndexerAliases;
  const rights = createStudioArtifactRightsService(database);
  const { writer } = input;
  if (writer && input.reservationCapacityBytes !== undefined && input.reservationCapacityBytes !== writer.capacityBytes) throw unavailable();
  const contracts = productContracts;
  const sessions = studioLargeUploadSessions;
  const artifacts = privateArtifactRevisions;
  const agreement = (s: Source) => and(eq(productEngagements.tenantId, s.tenantId),
    eq(productEngagements.productKey, 'studio'), eq(contracts.id, s.contractId),
    eq(contracts.termsSha256, s.termsSha256), eq(contracts.status, 'active'),
    isNotNull(contracts.acceptedAt), isNotNull(contracts.provisionedAt),
    lte(contracts.startsAt, clock), gt(contracts.endsAt, clock));
  const object = (s: Source) => and(eq(table.account, storage.account), eq(table.container, storage.container),
    eq(table.tenantId, s.tenantId), eq(table.projectId, s.projectId), eq(table.artifactId, s.artifactId),
    eq(table.revisionId, s.revisionId));
  const exact = (s: Source) => and(object(s), eq(table.canonicalContainer, storage.canonicalContainer),
    eq(table.contractId, s.contractId), eq(table.rightsDecisionId, s.rightsDecisionId),
    eq(table.termsSha256, s.termsSha256), eq(table.uploadSessionId, s.uploadSessionId),
    eq(table.manifestSha256, s.manifestSha256), eq(table.sha256, s.sha256), eq(table.byteLength, s.byteLength));
  const liveClaim = (s: Source, claim: Claim) => and(exact(s), eq(table.id, claim.id),
    eq(table.attemptId, claim.attemptId), gt(table.leaseExpiresAt, clock), isNull(table.versionId));
  async function promotedSession(source: z.infer<typeof approvedSource>, reader: Reader) {
    const { artifactId, contractId, projectId, tenantId } = source;
    const [session, ambiguous] = await reader.select({ uploadSessionId: sessions.id,
      manifestSha256: sessions.manifestSha256, byteLength: sessions.byteLength,
    }).from(sessions).innerJoin(artifacts, eq(artifacts.artifactId, sessions.artifactId))
      .where(and(eq(sessions.contractId, contractId), eq(sessions.tenantId, tenantId), eq(sessions.projectId, projectId),
        eq(sessions.artifactId, artifactId), eq(sessions.status, 'promoted'), eq(artifacts.storage, 'azure-blob'),
        eq(artifacts.revisionId, source.revisionId))).limit(2);
    return !ambiguous && session?.byteLength === source.byteLength ? session : null;
  }
  async function authorize(source: Source, reader: Reader, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!studioManagedAnalysisEnabled()) throw unavailable();
    const { artifactId, contractId, projectId, termsSha256 } = source;
    const [contract] = await reader.select({ terms: contracts.terms }).from(contracts)
      .innerJoin(productEngagements, eq(productEngagements.id, contracts.engagementId)).where(agreement(source));
    const terms = productTerms.safeParse(contract?.terms);
    if (!terms.success || !terms.data.studioProjectIds?.includes(projectId) ||
        !terms.data.capabilities.includes('video-analysis')) throw unavailable();
    const session = await promotedSession(source, reader);
    if (!session || session.uploadSessionId !== source.uploadSessionId || session.manifestSha256 !== source.manifestSha256) {
      throw unavailable();
    }
    const approved = await rights.resolveUse({ scope: revision(source), artifactId, contractId,
      capability: 'video-analysis', termsSha256 }, new Date(), reader);
    if (!approved || approved.rightsDecisionId !== source.rightsDecisionId || approved.revisionId !== source.revisionId ||
        approved.sha256 !== source.sha256 || approved.byteLength !== source.byteLength ||
        approved.contentType !== source.contentType) throw unavailable();
    signal.throwIfAborted();
  }
  function proof(source: Source, versionId: string): StudioIndexerBlobSource {
    const { account, container } = storage;
    const scoped = revision(source);
    studioIndexerBlobUrl({ account, container }, scoped, versionId);
    return { kind: 'managed-blob', storage: { account, container }, revision: scoped,
      byteLength: source.byteLength, sha256: source.sha256, contentType: source.contentType, versionId };
  }
  async function authorizeScope(source: z.infer<typeof approvedSource>, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!studioManagedAnalysisEnabled()) throw unavailable();
    const { tenantId, projectId, contractId } = source;
    await input.authorizeCurrentScope({ tenantId, projectId, contractId }, signal);
    signal.throwIfAborted();
  }
  const store = {
    async reserve(raw: unknown, signal: AbortSignal) {
      const capacityBytes = input.reservationCapacityBytes ?? writer?.capacityBytes;
      if (typeof capacityBytes !== 'bigint' || capacityBytes < 1n || capacityBytes > 1_000_000_000_000n) throw unavailable();
      const source = aliasSource.parse(raw);
      await authorizeScope(source, signal);
      return database.transaction(async (tx) => {
        const [engagement] = await tx.select({ id: productEngagements.id }).from(productEngagements)
          .where(and(eq(productEngagements.tenantId, source.tenantId), eq(productEngagements.productKey, 'studio'),
            eq(productEngagements.id, tx.select({ id: contracts.engagementId }).from(contracts)
              .where(eq(contracts.id, source.contractId))))).for('update');
        if (!engagement) throw unavailable();
        await authorize(source, tx, signal);
        const [existing] = await tx.select({ id: table.id }).from(table).where(exact(source));
        if (existing) return existing.id;
        const [usage] = await tx.select({ bytes: sql<string>`coalesce(sum(${table.byteLength}), 0)::text` })
          .from(table).where(eq(table.engagementId, engagement.id));
        if (!usage || typeof capacityBytes !== 'bigint' || BigInt(usage.bytes) + BigInt(source.byteLength) > capacityBytes) throw unavailable();
        signal.throwIfAborted();
        const [row] = await tx.insert(table).values({ ...source, ...storage, engagementId: engagement.id })
          .onConflictDoNothing().returning({ id: table.id });
        if (!row) throw unavailable();
        return row.id;
      });
    },
    async claim(raw: unknown, signal: AbortSignal) {
      const source = aliasSource.parse(raw);
      await authorizeScope(source, signal);
      return database.transaction(async (tx) => {
        await authorize(source, tx, signal);
        // A crashed attempt holds capacity and is never silently replaced by a new writer.
        const [row] = await tx.update(table).set({ attemptId: sql`gen_random_uuid()`,
          leaseExpiresAt: sql`${clock} + interval '16 minutes'` }).where(and(exact(source), isNull(table.attemptId)))
          .returning({ id: table.id, attemptId: table.attemptId, leaseExpiresAt: table.leaseExpiresAt });
        return row ? { id: row.id, attemptId: uuid.parse(row.attemptId), leaseExpiresAt: z.date().parse(row.leaseExpiresAt) } : null;
      });
    },
    async assertCurrent(raw: unknown, rawClaim: Claim, signal: AbortSignal) {
      const source = aliasSource.parse(raw);
      const claim = claimSchema.parse(rawClaim);
      await authorizeScope(source, signal);
      await authorize(source, database, signal);
      const [row] = await database.select({ id: table.id }).from(table).where(liveClaim(source, claim));
      if (!row) throw unavailable();
      signal.throwIfAborted();
    },
    async persistVerified(raw: unknown, rawClaim: Claim, verified: StudioIndexerBlobSource, signal: AbortSignal) {
      const source = aliasSource.parse(raw);
      const claim = claimSchema.parse(rawClaim);
      const expected = proof(source, verified.versionId);
      const r = expected.revision;
      if (verified.kind !== expected.kind || verified.contentType !== expected.contentType ||
          verified.storage.account !== expected.storage.account || verified.storage.container !== expected.storage.container ||
          verified.byteLength !== expected.byteLength || verified.sha256 !== expected.sha256 ||
          verified.revision.product !== r.product || verified.revision.tenantId !== r.tenantId ||
          verified.revision.projectId !== r.projectId || verified.revision.artifactId !== r.artifactId ||
          verified.revision.revisionId !== r.revisionId) throw unavailable();
      await authorizeScope(source, signal);
      return database.transaction(async (tx) => {
        await authorize(source, tx, signal);
        const [row] = await tx.update(table).set({ versionId: expected.versionId, verifiedAt: clock })
          .where(liveClaim(source, claim)).returning({ id: table.id });
        if (!row) throw unavailable();
        return expected;
      });
    },
    async resolve(raw: unknown, signal: AbortSignal) {
      const source = aliasSource.parse(raw);
      await authorizeScope(source, signal);
      await authorize(source, database, signal);
      const [row] = await database.select({ versionId: table.versionId }).from(table)
        .where(and(exact(source), isNotNull(table.verifiedAt)));
      signal.throwIfAborted();
      return row?.versionId ? proof(source, row.versionId) : null;
    },
  };
  async function inspectApproved(raw: unknown, signal: AbortSignal) {
    const source = approvedSource.parse(raw);
    await authorizeScope(source, signal);
    const session = await promotedSession(source, database);
    if (!session) return { state: 'unavailable' as const };
    const promoted = { ...source, uploadSessionId: session.uploadSessionId, manifestSha256: session.manifestSha256 };
    await authorize(promoted, database, signal);
    const [row] = await database.select({ versionId: table.versionId, verifiedAt: table.verifiedAt,
      expired: sql<boolean | null>`${table.leaseExpiresAt} <= ${clock}`,
    }).from(table).where(exact(promoted));
    signal.throwIfAborted();
    if (!row) return { state: 'unavailable' as const };
    if (row.verifiedAt && row.versionId) return { state: 'ready' as const, proof: proof(promoted, row.versionId) };
    return { state: row.expired ? 'reconciliation-required' as const : 'pending' as const };
  }
  return {
    reserve: store.reserve,
    async reserveApproved(raw: unknown, signal: AbortSignal) {
      const source = approvedSource.parse(raw);
      await authorizeScope(source, signal);
      const session = await promotedSession(source, database);
      if (!session) throw unavailable();
      const promoted = { ...source, uploadSessionId: session.uploadSessionId, manifestSha256: session.manifestSha256 };
      const id = await store.reserve(promoted, signal);
      return { id, source: promoted };
    },
    resolve: store.resolve,
    inspectApproved,
    async resolveApproved(raw: unknown, signal: AbortSignal) {
      const result = await inspectApproved(raw, signal);
      return result.state === 'ready' ? result.proof : null;
    },
    async prepare(raw: unknown, signal: AbortSignal) {
      if (!writer) throw unavailable();
      const source = aliasSource.parse(raw);
      const verified = await store.resolve(source, signal);
      if (verified) return { state: 'ready' as const, proof: verified };
      const claim = await store.claim(source, signal);
      if (!claim) {
        const [row] = await database.select({ attemptId: table.attemptId, expired: sql<boolean>`${table.leaseExpiresAt} <= ${clock}` })
          .from(table).where(exact(source));
        if (!row?.attemptId) throw unavailable();
        const current = await store.resolve(source, signal);
        if (current) return { state: 'ready' as const, proof: current };
        return { state: row.expired ? 'reconciliation-required' as const : 'pending' as const };
      }
      const owner = { id: claim.id, attemptId: claim.attemptId };
      const [session] = await database.select({ manifest: sessions.manifest }).from(sessions)
        .where(and(eq(sessions.id, source.uploadSessionId), eq(sessions.manifestSha256, source.manifestSha256)));
      if (!session) throw unavailable();
      const result = await prepareStudioIndexerBlobSource({ storage, canonicalContainer: storage.canonicalContainer,
        getStorageToken: writer.getStorageToken, getCanonicalReadToken: writer.getCanonicalReadToken, fetcher: writer.fetcher,
      }, {
        attemptId: owner.attemptId, manifest: session.manifest, manifestSha256: source.manifestSha256,
        artifact: { revision: revision(source), storage: 'azure-blob', byteLength: source.byteLength,
          sha256: source.sha256, contentType: source.contentType },
        authorizeCurrentLeaseAndSource: stop => store.assertCurrent(source, owner, stop),
      }, signal);
      return { state: 'ready' as const, proof: await store.persistVerified(source, owner, result, signal) };
    },
  };
}
