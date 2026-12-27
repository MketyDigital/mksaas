/** @jest-environment node */
import { eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { privateArtifactRevisions, productContracts, productEngagements, studioArtifactRights, studioIndexerAliases, studioLargeUploadSessions } from '@/shared/db/schema';
import { STUDIO_V2_BLOCK_BYTES } from '@/shared/infrastructure/studio-large-media-plan';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioIndexerAliasStore } from './studio-indexer-alias-store';

const flags = ['MKETY_STUDIO_LARGE_ANALYSIS_ENABLED', 'MKETY_STUDIO_SEEKABLE_PROBE_ENABLED', 'MKETY_STUDIO_MANAGED_INDEXER_SOURCE_ENABLED'];
const versionId = '2026-12-27T11:32:09.1234567Z';
const hash = (buffer: Uint8Array | string) => createHash('sha256').update(buffer).digest('hex');
const byteLength = 96_000_001;

it('reserves separate capacity, verifies and reuses only exact proof, and never retries an expired writer', async () => {
  const { database, client } = await enterprisePostgres([productEngagements, productContracts,
    privateArtifactRevisions, studioArtifactRights, studioLargeUploadSessions]);
  const previous = flags.map(key => process.env[key]);
  try {
    await client.exec(await readFile('src/shared/db/migrations/0096_studio_indexer_aliases.sql', 'utf8'));
    for (const key of flags) process.env[key] = 'true';
    const signal = new AbortController().signal;
    const tenantId = crypto.randomUUID();
    const projectId = crypto.randomUUID();
    const now = Date.now();
    const startsAt = new Date(now - 86400000);
    const endsAt = new Date(now + 86400000);
    const [engagement] = await database.insert(productEngagements).values({ tenantId, productKey: 'studio', engagementKey: 'fixture' }).returning();
    const terms = { legalVersion: 'v1', parties: 'Fixture', signatorySubject: 'signer', studioProjectIds: [projectId],
      startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(), currency: 'USD', commitmentMinor: '100',
      minimumFundingMinor: '100', serviceFeeMinor: '0', spendingLimitMinor: '100', fundingMode: 'full_period',
      engagementType: 'fixed_project', capabilities: ['video-analysis'], rateVersion: 'r1',
      rightsAndData: 'Fixture rights', serviceAndCancellation: 'Fixture service' };
    const termsSha256 = hash(JSON.stringify(terms));
    const [contract] = await database.insert(productContracts).values({ engagementId: engagement.id, version: 1,
      planVersionId: crypto.randomUUID(), terms, termsSha256, status: 'active', createdBy: 'ops',
      acceptedAt: startsAt, provisionedAt: startsAt, startsAt, endsAt }).returning();
    const contractId = contract.id;
    const first = Buffer.alloc(STUDIO_V2_BLOCK_BYTES);
    first.write('ftyp', 4);
    const middle = Buffer.alloc(STUDIO_V2_BLOCK_BYTES);
    const chunks = [first, ...Array<Buffer>(11).fill(middle), Buffer.alloc(1)];
    const digest = createHash('sha256');
    for (const chunk of chunks) digest.update(chunk);
    const sha256 = digest.digest('hex');
    const contentType = 'video/mp4';
    const manifest = { version: 2, contentType, byteLength, sha256, chunkSha256: chunks.map(hash) };
    const manifestSha256 = hash(JSON.stringify(manifest));
    async function source() {
      const [artifact] = await database.insert(privateArtifactRevisions).values({ tenantId, projectId, byteLength, sha256,
        product: 'studio', contentType, storage: 'azure-blob', idempotencyKey: crypto.randomUUID(), readyAt: startsAt }).returning();
      const { artifactId, revisionId } = artifact;
      const [rights] = await database.insert(studioArtifactRights).values({ artifactId, revisionId, contractId, sha256, termsSha256,
        capabilities: ['video-analysis'], rightsUntil: endsAt, retainUntil: endsAt, evidenceRef: 'fixture', approvedBy: 'ops', approvedAt: startsAt }).returning();
      const [session] = await database.insert(studioLargeUploadSessions).values({ contractId, tenantId, projectId, artifactId,
        operationSha256: hash(artifactId), manifestSha256, manifest, byteLength, status: 'promoted', sealedBy: 'owner', expiresAt: endsAt }).returning();
      return { tenantId, projectId, artifactId, revisionId, contractId, termsSha256, rightsDecisionId: rights.id,
        uploadSessionId: session.id, manifestSha256, byteLength, sha256, contentType };
    }
    const current = await source();
    const other = await source();
    const extra = await source();
    let committedAttempt: string | null = null;
    const fetcher = jest.fn(async (url: URL, init: RequestInit) => {
      if (!url.pathname.includes(current.artifactId)) throw new Error('Unknown supplier outcome.');
      const headers = { 'x-ms-version-id': versionId, 'content-type': contentType, 'content-length': String(byteLength) };
      if (init.method === 'HEAD') {
        if (url.pathname.startsWith('/alias-media/')) {
          return new Response(null, { status: 404, headers: { 'x-ms-error-code': 'BlobNotFound' } });
        }
        return new Response(null, { headers });
      }
      if (init.method === 'PUT') {
        const [row] = await database.select().from(studioIndexerAliases)
          .where(eq(studioIndexerAliases.artifactId, current.artifactId));
        expect(row?.attemptId).toBeTruthy();
        expect(row?.versionId).toBeNull();
        const blockId = url.searchParams.get('blockid');
        if (blockId) {
          expect(Buffer.from(blockId, 'base64').toString()).toMatch(new RegExp(`^${row!.attemptId}:\\d{4}$`));
        } else {
          const requestHeaders = new Headers(init.headers);
          expect(requestHeaders.get('if-none-match')).toBe('*');
          committedAttempt = requestHeaders.get('x-ms-meta-mketyattempt');
          expect(committedAttempt).toBe(row?.attemptId);
        }
        return new Response(null, { status: 201, headers });
      }
      expect(url.searchParams.get('versionid')).toBe(versionId);
      let index = 0;
      return new Response(new ReadableStream({ pull(controller) {
        const chunk = chunks[index++];
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      } }), { headers: { ...headers, 'x-ms-meta-mketyattempt': committedAttempt ?? '' } });
    });
    const config = { database, storage: { account: 'fixture', container: 'alias-media', canonicalContainer: 'canonical-media' },
      authorizeCurrentScope: async () => {} };
    const reader = createStudioIndexerAliasStore(config);
    const store = createStudioIndexerAliasStore({ ...config, writer: {
      capacityBytes: BigInt(byteLength) * 2n, getStorageToken: async () => 'fixture',
      getCanonicalReadToken: async () => 'fixture', fetcher: fetcher as unknown as typeof fetch,
    } });
    const { uploadSessionId: _session, manifestSha256: _manifest, ...approved } = current;
    await expect(reader.reserve(current, signal)).rejects.toThrow('unavailable');
    await expect(reader.prepare(current, signal)).rejects.toThrow('unavailable');
    expect(await reader.resolveApproved(approved, signal)).toBeNull();
    delete process.env[flags[0]!];
    await expect(store.reserve(current, signal)).rejects.toThrow('unavailable');
    process.env[flags[0]!] = 'true';
    const admission = createStudioIndexerAliasStore({ ...config, reservationCapacityBytes: BigInt(byteLength) * 2n });
    const reservation = await admission.reserveApproved(approved, signal);
    expect(fetcher).not.toHaveBeenCalled();
    await expect(admission.prepare(current, signal)).rejects.toThrow('unavailable');
    expect(reservation.source).toEqual(current);
    const id = reservation.id;
    expect(await store.reserve(current, signal)).toBe(id);
    await expect(reader.reserveApproved(approved, signal)).rejects.toThrow('unavailable');
    const contenders = await Promise.allSettled([admission.reserve(other, signal), admission.reserve(extra, signal)]);
    expect(contenders.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const winner = contenders[0]!.status === 'fulfilled' ? other : extra;
    const { uploadSessionId: _winnerSession, manifestSha256: _winnerManifest, ...approvedWinner } = winner;
    expect(await reader.inspectApproved(approvedWinner, signal)).toEqual({ state: 'pending' });
    const loser = winner === other ? extra : other;
    expect(await store.resolve(current, signal)).toBeNull();
    const preparations = await Promise.all([store.prepare(current, signal), store.prepare(current, signal)]);
    expect(preparations).toContainEqual({ state: 'ready', proof: expect.objectContaining({ versionId, byteLength, sha256 }) });
    expect(fetcher.mock.calls.map(([, request]) => request.method))
      .toEqual(['HEAD', 'HEAD', ...Array<string>(chunks.length + 1).fill('PUT'), 'GET']);
    expect(await store.resolve(current, signal)).toMatchObject({ versionId });
    expect(await reader.resolveApproved(approved, signal)).toMatchObject({ versionId, sha256, byteLength });
    await expect(reader.resolveApproved({ ...approved, projectId: crypto.randomUUID() }, signal)).resolves.toBeNull();
    await expect(store.resolve({ ...current, manifestSha256: hash('drift') }, signal)).rejects.toThrow('unavailable');
    await database.update(studioArtifactRights).set({ revokedAt: new Date() }).where(eq(studioArtifactRights.id, current.rightsDecisionId));
    await expect(store.resolve(current, signal)).rejects.toThrow('unavailable');

    await expect(store.prepare(winner, signal)).rejects.toThrow('Unknown supplier outcome.');
    expect(await store.prepare(winner, signal)).toEqual({ state: 'pending' });
    await database.update(studioIndexerAliases).set({ leaseExpiresAt: new Date(0) }).where(eq(studioIndexerAliases.artifactId, winner.artifactId));
    expect(await store.prepare(winner, signal)).toEqual({ state: 'reconciliation-required' });
    expect(await reader.inspectApproved(approvedWinner, signal)).toEqual({ state: 'reconciliation-required' });
    await expect(store.reserve(loser, signal)).rejects.toThrow('unavailable');
    expect(fetcher).toHaveBeenCalledTimes(chunks.length + 5);
  } finally {
    flags.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
    await client.close();
  }
}, 30_000);
