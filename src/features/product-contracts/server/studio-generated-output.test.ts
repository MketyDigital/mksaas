/** @jest-environment node */
import { eq } from 'drizzle-orm';

import { privateArtifactRevisions, productContracts, productContractUsage, productEngagements, sharedJobs, studioArtifactRights } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';

import { createProductContractService } from './service';
import { createStudioArtifactRightsService } from './studio-artifact-rights';
import { studioCapabilityRequestKey, studioGeneratedOutputKey } from './studio-capability-keys';
import { createStudioRetirementService } from './studio-retirement';

it('binds generated output evidence to one settled agreement and requires a separate rights review', async () => {
  const fixture = await enterprisePostgres([productEngagements, productContracts, productContractUsage, privateArtifactRevisions, sharedJobs, studioArtifactRights]);
  try {
    const { database } = fixture;
    const tenantId = crypto.randomUUID(), projectId = crypto.randomUUID();
    const now = new Date('2026-12-17T12:00:00Z');
    const terms = { legalVersion: 'v1', parties: 'Fixture', signatorySubject: 'signer', studioProjectIds: [projectId],
      startsAt: '2026-01-01T00:00:00Z', endsAt: '2027-01-01T00:00:00Z', currency: 'USD',
      commitmentMinor: '100', minimumFundingMinor: '100', serviceFeeMinor: '0', spendingLimitMinor: '100',
      fundingMode: 'full_period', engagementType: 'fixed_project', capabilities: ['image'],
      rateVersion: 'r1', rightsAndData: 'Reviewed separately', serviceAndCancellation: 'Fixture' };
    const [engagement] = await database.insert(productEngagements).values({ tenantId, productKey: 'studio', engagementKey: 'fixture' }).returning();
    const contract = { productKey: 'studio' as const, tenantId, engagementId: engagement.id };
    const [agreement] = await database.insert(productContracts).values({
      engagementId: engagement.id, version: 1, planVersionId: crypto.randomUUID(), terms, termsSha256: 'a'.repeat(64),
      status: 'active', createdBy: 'ops', acceptedAt: now, provisionedAt: now,
      startsAt: new Date(terms.startsAt), endsAt: new Date(terms.endsAt),
    }).returning();
    const key = studioCapabilityRequestKey(projectId, 'operation');
    const outputKey = studioGeneratedOutputKey(agreement.id, key);
    const [artifact] = await database.insert(privateArtifactRevisions).values({
      tenantId, projectId, product: 'studio', idempotencyKey: outputKey, storage: 'azure-blob',
      sha256: 'b'.repeat(64), byteLength: 10, contentType: 'image/png', readyAt: now,
    }).returning();
    const identity = { routeId: 'route', provider: 'azure-openai', deployment: 'image', version: 'v1' };
    const price = { ...identity, projectId, rateVersion: 'r1',
      meters: [{ meter: 'images', maxQuantity: '1', minorPerUnit: '2', providerUsdMicrosPerUnit: '3' }] };
    await database.insert(productContractUsage).values({ contractId: agreement.id, requestKey: key, capability: 'image',
      reservedMinor: 2n, reservedProviderCostUsdMicros: 3n, pricingSnapshot: price });
    const receipt = { ...identity, usage: { status: 'reported', units: [{ meter: 'images', quantity: '1' }] } };
    const grant = { contractId: agreement.id, artifactId: artifact.artifactId, projectId, revisionId: artifact.revisionId,
      sha256: artifact.sha256, capabilities: ['image'], rightsUntil: '2026-12-20T00:00:00Z',
      retainUntil: '2026-12-21T00:00:00Z', evidenceRef: 'fixture-review:1' };
    const use = { scope: { product: 'studio' as const, tenantId, projectId }, contractId: agreement.id,
      artifactId: artifact.artifactId, capability: 'image', termsSha256: agreement.termsSha256 };
    const ledger = createProductContractService(database);
    const rights = createStudioArtifactRightsService(database);
    await expect(rights.approve(contract, 'ops', grant, now)).rejects.toThrow('settlement unavailable');
    await expect(ledger.recordCapabilityReceipt(contract, agreement.id, key, receipt, [crypto.randomUUID()])).rejects.toThrow('output unavailable');
    await expect(ledger.recordCapabilityReceipt(contract, agreement.id, key, receipt)).rejects.toThrow('output unavailable');
    await ledger.recordCapabilityReceipt(contract, agreement.id, key, receipt, [artifact.artifactId]);
    await ledger.recordCapabilityReceipt(contract, agreement.id, key, receipt, [artifact.artifactId]);
    await expect(rights.approve(contract, 'ops', grant, now)).rejects.toThrow('settlement unavailable');
    await expect(ledger.recordCapabilityReceipt(contract, agreement.id, key, { ...receipt, providerRequestId: 'conflict' }, [artifact.artifactId])).rejects.toThrow('Conflicting');
    await database.update(privateArtifactRevisions).set({ sha256: 'd'.repeat(64) }).where(eq(privateArtifactRevisions.artifactId, artifact.artifactId));
    await expect(ledger.recordCapabilityReceipt(contract, agreement.id, key, receipt, [artifact.artifactId])).rejects.toThrow('Conflicting');
    await database.update(privateArtifactRevisions).set({ sha256: artifact.sha256 }).where(eq(privateArtifactRevisions.artifactId, artifact.artifactId));
    await ledger.settleRecordedCapability(contract, agreement.id, key);
    await ledger.recordCapabilityReceipt(contract, agreement.id, key, receipt, [artifact.artifactId]);
    await ledger.settleRecordedCapability(contract, agreement.id, key);
    expect(await database.query.productContractUsage.findFirst({ where: eq(productContractUsage.requestKey, key) })).toMatchObject({
      status: 'settled', actualMinor: 2n, actualProviderCostUsdMicros: 3n, providerReceipt: { outputArtifact: {
        artifactId: artifact.artifactId, revisionId: artifact.revisionId, sha256: artifact.sha256,
      } },
    });
    await expect(rights.canUse(use, now)).resolves.toBe(false);
    await database.update(privateArtifactRevisions).set({ sha256: 'c'.repeat(64) }).where(eq(privateArtifactRevisions.artifactId, artifact.artifactId));
    await expect(rights.approve(contract, 'ops', { ...grant, sha256: 'c'.repeat(64) }, now)).rejects.toThrow('evidence mismatch');
    await database.update(privateArtifactRevisions).set({ sha256: artifact.sha256 }).where(eq(privateArtifactRevisions.artifactId, artifact.artifactId));
    await rights.approve(contract, 'ops', grant, now);
    await expect(rights.canUse(use, now)).resolves.toBe(true);
    await expect(rights.canUse({ ...use, contractId: crypto.randomUUID() }, now)).resolves.toBe(false);
    await rights.revoke(contract, 'ops', { contractId: agreement.id, artifactId: artifact.artifactId, projectId }, now);
    await expect(rights.canUse(use, now)).resolves.toBe(false);
    const retirement = createStudioRetirementService(database);
    const target = { tenantId, projectId, artifactId: artifact.artifactId, revisionId: artifact.revisionId,
      contractId: agreement.id, sha256: artifact.sha256 };
    const review = { ...target, account: 'fixtureaccount', container: 'private-media',
      evidenceRef: 'legal-review:1', legalAndDependencyReviewComplete: true };
    await expect(retirement.retire(review, 'ops-reviewer', now)).rejects.toThrow('retention');
    const elapsed = new Date('2026-12-22T00:00:00Z');
    await retirement.retire(review, 'ops-reviewer', elapsed);
    const index = createPostgresArtifactIndex(database);
    const signal = new AbortController().signal;
    await expect(index.findReady(use.scope, artifact.artifactId, signal)).resolves.toBeNull();
    await expect(index.reserveOutput({ ...use.scope, idempotencyKey: outputKey }, {
      storage: artifact.storage, sha256: artifact.sha256, byteLength: artifact.byteLength, contentType: artifact.contentType,
    }, signal)).rejects.toThrow('conflicts');
    const deleteExact = jest.fn().mockResolvedValue(undefined);
    const previous = process.env.MKETY_STUDIO_RETENTION_PURGE_ENABLED;
    try {
      process.env.MKETY_STUDIO_RETENTION_PURGE_ENABLED = 'true';
      await expect(retirement.acceptStorageDeletion(target, 'ops-second', deleteExact, elapsed)).rejects.toThrow('grace');
      const afterGrace = new Date(elapsed.getTime() + 900_001);
      await expect(retirement.acceptStorageDeletion(target, 'ops-reviewer', deleteExact, afterGrace)).rejects.toThrow('grace');
      expect(deleteExact).not.toHaveBeenCalled();
      await retirement.acceptStorageDeletion(target, 'ops-second', deleteExact, afterGrace);
      expect(deleteExact).toHaveBeenCalledTimes(1);
      expect(await database.query.privateArtifactRevisions.findFirst({ where: eq(privateArtifactRevisions.artifactId, artifact.artifactId) }))
        .toMatchObject({ readyAt: null, retiredAt: elapsed, storageDeleteAcceptedAt: afterGrace });
    } finally {
      if (previous === undefined) delete process.env.MKETY_STUDIO_RETENTION_PURGE_ENABLED;
      else process.env.MKETY_STUDIO_RETENTION_PURGE_ENABLED = previous;
    }
  } finally {
    await fixture.client.close();
  }
});
