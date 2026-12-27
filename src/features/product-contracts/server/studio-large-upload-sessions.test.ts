/** @jest-environment node */
import { eq } from 'drizzle-orm';

import { externalIdentities, privateArtifactRevisions, productContracts, productEngagements, projects, studioLargeUploadSessions } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioLargeUploadSession, finalizeNextStudioLargeUpload, issueStudioLargeUploadGrant, releaseStudioLargeUploadReservation, sealStudioLargeUpload } from './studio-large-upload-sessions';
import { readStudioUploadUsage, reserveStudioUpload } from './studio-upload-admission';

it('reserves exact large-media quota, binds retries, and shares one allowance and promotes verified bytes', async () => {
  const fixture = await enterprisePostgres([externalIdentities, privateArtifactRevisions, productContracts,
    productEngagements, projects, studioLargeUploadSessions]);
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
    const promote = jest.fn(async ({ artifact }: { artifact: { byteLength: number } }) => { expect(artifact.byteLength).toBe(5000000000); });
    expect(await finalizeNextStudioLargeUpload(database, promote, signal)).toBe(true);
    expect(promote).toHaveBeenCalledTimes(1);
    expect(await finalizeNextStudioLargeUpload(database, promote, signal)).toBe(false);
    const [after] = await database.select().from(privateArtifactRevisions).where(eq(privateArtifactRevisions.artifactId, sealed.artifactId));
    expect(after?.readyAt).not.toBeNull();
    expect(await readStudioUploadUsage(database, tenantId, agreement.id)).toEqual({ bytes: '5000000000', files: '1' });
  } finally {
    if (previous === undefined) delete process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED;
    else process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED = previous;
    await fixture.client.close();
  }
});

