/** @jest-environment node */
import { eq } from 'drizzle-orm';

import { externalIdentities, privateArtifactRevisions, productContracts, productEngagements, projects, studioLargeUploadSessions } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { readStudioUploadUsage, reserveStudioUpload } from './studio-upload-admission';

it('enforces exact agreement upload allowance atomically, including pending reservations, without touching storage', async () => {
  const fixture = await enterprisePostgres([externalIdentities, privateArtifactRevisions, productContracts, productEngagements, projects, studioLargeUploadSessions]);
  try {
    const { database, client } = fixture;
    const tenantId = crypto.randomUUID();
    await client.exec(`CREATE TABLE saas_template.tenant_memberships (tenant_id uuid NOT NULL, user_id text NOT NULL);
      INSERT INTO saas_template.tenant_memberships VALUES ('${tenantId}', 'owner'), ('${tenantId}', 'other');`);
    await database.insert(externalIdentities).values([{ userId: 'owner', provider: 'zitadel', subject: 'signer' },
      { userId: 'other', provider: 'zitadel', subject: 'unassigned' }]);
    const [project] = await database.insert(projects).values({ tenantId, name: 'Project', slug: 'fixture' }).returning();
    const [engagement] = await database.insert(productEngagements).values({ tenantId, productKey: 'studio', engagementKey: 'fixture' }).returning();
    const now = new Date('2026-12-20T00:00:00Z');
    const terms = { legalVersion: 'v1', parties: 'Fixture', signatorySubject: 'signer', studioProjectIds: [project.id],
      studioUploads: { totalBytes: '10', maxFiles: 2, maxFileBytes: 8 }, startsAt: '2026-01-01T00:00:00Z', endsAt: '2027-01-01T00:00:00Z',
      currency: 'USD', commitmentMinor: '100', minimumFundingMinor: '100', serviceFeeMinor: '0', spendingLimitMinor: '100',
      fundingMode: 'full_period', engagementType: 'fixed_project', capabilities: ['media-upload'], rateVersion: 'r1',
      rightsAndData: 'Fixture rights', serviceAndCancellation: 'Fixture service' };
    const [agreement] = await database.insert(productContracts).values({ engagementId: engagement.id, version: 1,
      planVersionId: crypto.randomUUID(), terms, termsSha256: 'a'.repeat(64), status: 'active', createdBy: 'ops',
      acceptedAt: now, provisionedAt: now, startsAt: new Date(terms.startsAt), endsAt: new Date(terms.endsAt) }).returning();
    const input = { contractId: agreement.id, engagementId: engagement.id, projectId: project.id, operationKey: crypto.randomUUID(),
      byteLength: 6, sha256: 'b'.repeat(64), contentType: 'image/png' };
    const signal = new AbortController().signal;
    await expect(reserveStudioUpload(database, 'other', input, signal, now)).rejects.toThrow('Upload unavailable');
    const results = await Promise.allSettled([reserveStudioUpload(database, 'owner', input, signal, now),
      reserveStudioUpload(database, 'owner', { ...input, operationKey: crypto.randomUUID() }, signal, now)]);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(await readStudioUploadUsage(database, tenantId, agreement.id)).toEqual({ bytes: '6', files: '1' });
    const firstWon = results[0].status === 'fulfilled';
    const pending = (await database.select().from(privateArtifactRevisions))[0]!;
    expect(pending.readyAt).toBeNull();
    if (firstWon) {
      expect((await reserveStudioUpload(database, 'owner', input, signal, now)).artifactId).toBe(pending.artifactId);
      await expect(reserveStudioUpload(database, 'owner', { ...input, sha256: 'c'.repeat(64) }, signal, now)).rejects.toThrow('conflict');
    }
    await reserveStudioUpload(database, 'owner', { ...input, operationKey: crypto.randomUUID(), byteLength: 4 }, signal, now);
    await expect(reserveStudioUpload(database, 'owner', { ...input, operationKey: crypto.randomUUID(), byteLength: 1 }, signal, now)).rejects.toThrow('allowance exhausted');
    const old = process.env.MKETY_STUDIO_RESUMABLE_UPLOADS_ENABLED;
    try {
      process.env.MKETY_STUDIO_RESUMABLE_UPLOADS_ENABLED = 'true';
      // Isolated fixture raises the agreement allowance for this second scenario.
      await database.update(productContracts).set({ terms: { ...terms, studioUploads: { totalBytes: '30', maxFiles: 5, maxFileBytes: 8 } } }).where(eq(productContracts.id, agreement.id));
      const chunked = { ...input, operationKey: crypto.randomUUID(), chunkSha256: ['d'.repeat(64)] };
      const held = await reserveStudioUpload(database, 'owner', chunked, signal, now);
      expect((await reserveStudioUpload(database, 'owner', chunked, signal, now)).artifactId).toBe(held.artifactId);
      await expect(reserveStudioUpload(database, 'owner', { ...chunked, chunkSha256: ['e'.repeat(64)] }, signal, now)).rejects.toThrow('conflict');
      await expect(reserveStudioUpload(database, 'owner', { ...chunked, chunkSha256: undefined }, signal, now)).rejects.toThrow('conflict');
      expect(await readStudioUploadUsage(database, tenantId, agreement.id)).toEqual({ bytes: '16', files: '3' });
    } finally {
      if (old === undefined) delete process.env.MKETY_STUDIO_RESUMABLE_UPLOADS_ENABLED;
      else process.env.MKETY_STUDIO_RESUMABLE_UPLOADS_ENABLED = old;
    }
    await database.update(productContracts).set({ terms: { ...terms, studioUploads: undefined } }).where(eq(productContracts.id, agreement.id));
    await expect(reserveStudioUpload(database, 'owner', { ...input, operationKey: crypto.randomUUID(), byteLength: 1 }, signal, now)).rejects.toThrow('Upload unavailable');
  } finally { await fixture.client.close(); }
});
