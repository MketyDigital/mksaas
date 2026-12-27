/** @jest-environment node */
import { eq } from 'drizzle-orm';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';

import { externalIdentities, privateArtifactRevisions, productContracts, productEngagements, projects, sharedJobs, studioArtifactRights, studioLargeUploadSessions } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioLargeUploadSession, finalizeNextStudioLargeUpload, issueStudioLargeUploadGrant, recoverNextStudioLargeUpload, releaseStudioLargeUploadReservation, sealStudioLargeUpload } from './studio-large-upload-sessions';
import { releaseTerminalStudioUpload } from './studio-terminal-upload-release';
import { studioTerminalUploadProof } from './studio-terminal-upload-evidence';
import { readStudioUploadUsage, reserveStudioUpload, studioUploadPrefix } from './studio-upload-admission';

it('reserves exact large-media quota, binds retries, and shares one allowance and promotes verified bytes', async () => {
  const fixture = await enterprisePostgres([externalIdentities, privateArtifactRevisions, productContracts,
    productEngagements, projects, sharedJobs, studioArtifactRights, studioLargeUploadSessions]);
  const previous = process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED;
  try {
    process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED = 'true';
    const { database, client } = fixture;
    const tenantId = crypto.randomUUID();
    await client.exec(`CREATE TABLE saas_template.tenant_memberships (tenant_id uuid NOT NULL, user_id text NOT NULL);
      INSERT INTO saas_template.tenant_memberships VALUES ('${tenantId}', 'owner');`);
    await database.insert(externalIdentities).values({ userId: 'owner', provider: 'zitadel', subject: 'signer' });
    const [project] = await database.insert(projects).values({ tenantId, name: 'Project', slug: 'fixture' }).returning();
    const [engagement] = await database.insert(productEngagements).values({ tenantId, productKey: 'studio', engagementKey: 'fixture' }).returning();
    const now = new Date();
    const terms = { legalVersion: 'v1', parties: 'Fixture', signatorySubject: 'signer', studioProjectIds: [project.id],
      studioUploads: { totalBytes: '5000000000', maxFiles: 2, maxFileBytes: 5000000000 },
      startsAt: new Date(now.getTime() - 86400000).toISOString(), endsAt: new Date(now.getTime() + 86400000).toISOString(), currency: 'USD',
      commitmentMinor: '100', minimumFundingMinor: '100', serviceFeeMinor: '0', spendingLimitMinor: '100',
      fundingMode: 'full_period', engagementType: 'fixed_project', capabilities: ['media-upload'], rateVersion: 'r1',
      rightsAndData: 'Fixture rights', serviceAndCancellation: 'Fixture service' };
    const [agreement] = await database.insert(productContracts).values({ engagementId: engagement.id, version: 1,
      planVersionId: crypto.randomUUID(), terms, termsSha256: 'a'.repeat(64), status: 'active', createdBy: 'ops',
      acceptedAt: now, provisionedAt: now, startsAt: new Date(terms.startsAt), endsAt: new Date(terms.endsAt) }).returning();
    const scope = { contractId: agreement.id, engagementId: engagement.id, projectId: project.id, operationKey: crypto.randomUUID() };
    const manifest = { version: 2, contentType: 'video/mp4', byteLength: 5000000000,
      sha256: 'a'.repeat(64), chunkSha256: Array.from({ length: 625 }, () => 'b'.repeat(64)) };
    const signal = new AbortController().signal;
    const input = { ...scope, manifest };
    await expect(createStudioLargeUploadSession(database, 'other', input, signal, now)).rejects.toThrow();
    const held = await createStudioLargeUploadSession(database, 'owner', input, signal, now);
    expect((await createStudioLargeUploadSession(database, 'owner', input, signal, now)).id).toBe(held.id);
    await expect(createStudioLargeUploadSession(database, 'owner', {
      ...input, manifest: { ...manifest, sha256: 'c'.repeat(64) },
    }, signal, now)).rejects.toThrow();
    await expect(createStudioLargeUploadSession(database, 'owner', {
      ...input, operationKey: crypto.randomUUID(),
    }, signal, now)).rejects.toThrow();
    await expect(reserveStudioUpload(database, 'owner', { ...scope, operationKey: crypto.randomUUID(),
      byteLength: 1, sha256: 'd'.repeat(64), contentType: 'image/png' }, signal, now)).rejects.toThrow('allowance exhausted');
    await releaseStudioLargeUploadReservation(database, 'owner', scope, signal, now);
    const [released] = await database.select().from(studioLargeUploadSessions).where(eq(studioLargeUploadSessions.id, held.id));
    expect(released.status).toBe('released');
    await expect(createStudioLargeUploadSession(database, 'owner', input, signal, now)).rejects.toThrow();
    const nextScope = { ...scope, operationKey: crypto.randomUUID() };
    const next = await createStudioLargeUploadSession(database, 'owner', { ...nextScope, manifest }, signal, now);
    expect(next.id).not.toBe(held.id);
    const grant = await issueStudioLargeUploadGrant(database, 'owner', nextScope, next.id,
      async (_tenant, sessionId, expiresAt) => ({ provider: 'fixture', sessionId, expiresAt, url: 'https://example.com/staging' }), signal);
    expect(grant.sessionId).toBe(next.id);
    await expect(releaseStudioLargeUploadReservation(database, 'owner', nextScope, signal)).rejects.toThrow();
    await expect(issueStudioLargeUploadGrant(database, 'other', nextScope, next.id,
      async (_tenant, sessionId, expiresAt) => ({ provider: 'fixture', sessionId, expiresAt, url: 'https://example.com/staging' }), signal)).rejects.toThrow();
    const sealed = await sealStudioLargeUpload(database, 'owner', { ...nextScope, sessionId: next.id }, signal);
    expect(sealed.status).toBe('sealed');
    expect(await readStudioUploadUsage(database, tenantId, agreement.id)).toEqual({ bytes: '5000000000', files: '1' });
    const [before] = await database.select().from(privateArtifactRevisions).where(eq(privateArtifactRevisions.artifactId, sealed.artifactId));
    expect(before?.readyAt).toBeNull();
    const promote = jest.fn(async ({ artifact, writeExpiresAt }: { artifact: { byteLength: number }; writeExpiresAt: Date }) => {
      expect(artifact.byteLength).toBe(5000000000);
      const [claim] = await database.select().from(studioLargeUploadSessions)
        .where(eq(studioLargeUploadSessions.id, sealed.sessionId));
      expect(writeExpiresAt).toEqual(claim?.leaseExpiresAt);
      expect(writeExpiresAt.getTime()).toBeGreaterThan(Date.now());
      throw new Error('provider outcome unknown');
    });
    await expect(finalizeNextStudioLargeUpload(database, promote, signal)).rejects.toThrow('provider outcome unknown');
    const expireLease = () => database.update(studioLargeUploadSessions).set({ leaseExpiresAt: new Date(0) })
      .where(eq(studioLargeUploadSessions.id, sealed.sessionId));
    await expireLease();
    await expect(finalizeNextStudioLargeUpload(database, promote, signal)).rejects.toThrow('provider outcome unknown');
    await expireLease();
    await expect(finalizeNextStudioLargeUpload(database, promote, signal)).rejects.toThrow('provider outcome unknown');
    expect(await finalizeNextStudioLargeUpload(database, promote, signal)).toBe(false);
    expect(promote).toHaveBeenCalledTimes(3);

    const recoveryFlag = 'MKETY_STUDIO_SEALED_RECOVERY_ENABLED';
    const previousRecovery = process.env[recoveryFlag];
    const verify = jest.fn(async () => false);
    try {
      await expireLease();
      delete process.env[recoveryFlag];
      expect(await recoverNextStudioLargeUpload(database, verify, signal)).toBe(false);
      expect(verify).not.toHaveBeenCalled();
      process.env[recoveryFlag] = 'true';
      expect(await recoverNextStudioLargeUpload(database, verify, signal)).toBe(false);
      expect(await recoverNextStudioLargeUpload(database, verify, signal)).toBe(false);
      expect(verify).toHaveBeenCalledTimes(1);
      const [heldArtifact] = await database.select().from(privateArtifactRevisions).where(eq(privateArtifactRevisions.artifactId, sealed.artifactId));
      expect(heldArtifact?.readyAt).toBeNull();
      expect(await readStudioUploadUsage(database, tenantId, agreement.id)).toEqual({ bytes: '5000000000', files: '1' });
      await expireLease();
      verify.mockImplementationOnce(async () => { await expireLease(); return true; });
      await expect(recoverNextStudioLargeUpload(database, verify, signal)).rejects.toThrow('upload unavailable');
      await expireLease();
      verify.mockResolvedValueOnce(true);
      expect(await recoverNextStudioLargeUpload(database, verify, signal)).toBe(true);
      expect(await recoverNextStudioLargeUpload(database, verify, signal)).toBe(false);
    } finally {
      if (previousRecovery === undefined) delete process.env[recoveryFlag];
      else process.env[recoveryFlag] = previousRecovery;
    }
    const [after] = await database.select().from(privateArtifactRevisions).where(eq(privateArtifactRevisions.artifactId, sealed.artifactId));
    expect(after?.readyAt).not.toBeNull();
    expect(await readStudioUploadUsage(database, tenantId, agreement.id)).toEqual({ bytes: '5000000000', files: '1' });
    // A second exhausted attempt is not a delivered file. A signed fence
    // plus fresh active-key/block-list absence releases only that claim.
    const old = new Date(Date.now() - 7_200_000);
    const failedManifest = { version: 2, contentType: 'video/mp4', byteLength: 1, sha256: 'd'.repeat(64), chunkSha256: ['d'.repeat(64)] };
    const manifestSha256 = createHash('sha256').update(JSON.stringify(failedManifest)).digest('hex');
    const operationSha256 = 'e'.repeat(64);
    const [failedArtifact] = await database.insert(privateArtifactRevisions).values({
      tenantId, projectId: project.id, product: 'studio', storage: 'azure-blob',
      sha256: failedManifest.sha256, byteLength: 1, contentType: 'video/mp4',
      idempotencyKey: studioUploadPrefix(agreement.id) + operationSha256 + '-' + manifestSha256 + '-direct',
    }).returning();
    const [failed] = await database.insert(studioLargeUploadSessions).values({
      tenantId, projectId: project.id, contractId: agreement.id, operationSha256, manifestSha256,
      manifest: failedManifest, byteLength: 1, status: 'sealed', artifactId: failedArtifact.artifactId,
      sealedBy: 'owner', expiresAt: old, grantExpiresAt: old, leaseExpiresAt: old, leaseToken: crypto.randomUUID(), promotionAttempts: 3,
    }).returning();
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pem = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }));
    const proof = studioTerminalUploadProof.parse({
      kind: 'studio-terminal-upload-release-v1', tenantId, projectId: project.id, contractId: agreement.id,
      sessionId: failed.id, artifactId: failedArtifact.artifactId, revisionId: failedArtifact.revisionId,
      manifestSha256, outputSha256: failedManifest.sha256, account: 'fixture', stagingContainer: 'staging', artifactContainer: 'media',
      leaseToken: failed.leaseToken, leaseExpiresAt: old.toISOString(), grantExpiresAt: old.toISOString(),
      sessionExpiresAt: old.toISOString(), fencedAt: new Date(Date.now() - 60_000).toISOString(),
      writerFenceEvidenceRef: 'ops:fixture', allWritersFenced: true,
    });
    const payload = Buffer.from(JSON.stringify(proof)), signature = sign(null, payload, privateKey);
    const config = {
      MKETY_STUDIO_TERMINAL_UPLOAD_RELEASE_ENABLED: 'true',
      MKETY_STUDIO_TERMINAL_RELEASE_KEY_SHA256: createHash('sha256').update(pem).digest('hex'),
      MKETY_SHARED_JOB_BLOB_ACCOUNT: 'fixture', MKETY_SHARED_JOB_BLOB_CONTAINER: 'media',
      MKETY_STUDIO_STAGING_CONTAINER: 'staging',
    };
    const prior = Object.keys(config).map(key => [key, process.env[key]] as const);
    Object.assign(process.env, config);
    try {
      const missing = () => new Response(null, { status: 404, headers: { 'x-ms-error-code': 'BlobNotFound' } });
      const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
      const release = () => releaseTerminalStudioUpload({ database, payload, signature, publicKey: pem, signal, fetcher,
        getReadToken: async () => 'reader', getCleanupToken: async () => 'cleanup' });
      expect(await readStudioUploadUsage(database, tenantId, agreement.id)).toEqual({ bytes: '5000000001', files: '2' });
      fetcher.mockResolvedValueOnce(missing()).mockResolvedValueOnce(new Response('<BlockList/>'));
      await expect(release()).rejects.toThrow('release unavailable');
      expect(await readStudioUploadUsage(database, tenantId, agreement.id)).toEqual({ bytes: '5000000001', files: '2' });
      fetcher.mockClear();
      fetcher.mockImplementation(async (url, options) => {
        if (options?.method === 'DELETE') {
          expect(String(url)).toContain('/staging/');
          return new Response(null, { status: 202 });
        }
        return missing();
      });
      expect(await release()).toEqual({ state: 'released' });
      expect(fetcher).toHaveBeenCalledTimes(6);
      expect(await readStudioUploadUsage(database, tenantId, agreement.id)).toEqual({ bytes: '5000000000', files: '1' });
      const [tombstone] = await database.select().from(privateArtifactRevisions).where(eq(privateArtifactRevisions.artifactId, failedArtifact.artifactId));
      expect(tombstone.retiredAt).not.toBeNull();
      expect(tombstone.readyAt).toBeNull();
      expect(await release()).toEqual({ state: 'released' });
      expect(fetcher).toHaveBeenCalledTimes(6);
    } finally {
      for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }

  } finally {
    if (previous === undefined) delete process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED;
    else process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED = previous;
    await fixture.client.close();
  }
});

