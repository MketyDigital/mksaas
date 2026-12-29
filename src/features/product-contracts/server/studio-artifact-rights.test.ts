/** @jest-environment node */
import { eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';

import { privateArtifactRevisions, productContracts, productContractUsage, productEngagements, sharedJobs } from '@/shared/db/schema';
import { derivedResultKey, planMediaDerivation } from '@/shared/infrastructure/media-derivation-reuse';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioArtifactRightsService } from './studio-artifact-rights';
import { readStudioRetentionOverview } from './studio-retention-overview';

it('requires an explicit ready revision grant and denies expired, mismatched or revoked rights', async () => {
  const fixture = await enterprisePostgres([productEngagements, productContracts, productContractUsage, privateArtifactRevisions, sharedJobs]);
  try {
    const { database } = fixture;
    await fixture.client.exec(readFileSync('src/shared/db/migrations/0059_studio_artifact_rights.sql', 'utf8'));
    // The fixture builds the current usage schema; apply only the rights half of migration 0060.
    await fixture.client.exec(readFileSync('src/shared/db/migrations/0060_studio_lineage_and_recovery.sql', 'utf8').split('--> statement-breakpoint')[0]);
    const tenantId = crypto.randomUUID();
    const projectId = crypto.randomUUID();
    const now = new Date('2026-12-17T12:00:00Z');
    const terms = {
      legalVersion: 'v1', parties: 'Fixture', signatorySubject: 'signer', studioProjectIds: [projectId],
      startsAt: '2026-01-01T00:00:00Z', endsAt: '2027-01-01T00:00:00Z', currency: 'USD',
      commitmentMinor: '100', minimumFundingMinor: '100', serviceFeeMinor: '0', spendingLimitMinor: '100',
      fundingMode: 'full_period', engagementType: 'fixed_project', capabilities: ['transcription', 'video-analysis'],
      rateVersion: 'r1', rightsAndData: 'Fixture rights', serviceAndCancellation: 'Fixture support',
    };
    const [engagement] = await database.insert(productEngagements).values({
      tenantId, productKey: 'studio', engagementKey: 'fixture',
    }).returning();
    const [agreement] = await database.insert(productContracts).values({
      engagementId: engagement.id, version: 1, planVersionId: crypto.randomUUID(),
      terms, termsSha256: 'a'.repeat(64), status: 'active', createdBy: 'ops', acceptedAt: now, provisionedAt: now,
      startsAt: new Date(terms.startsAt), endsAt: new Date(terms.endsAt),
    }).returning();
    const [artifact] = await database.insert(privateArtifactRevisions).values({
      tenantId, projectId, product: 'studio', idempotencyKey: 'fixture', storage: 'azure-blob',
      sha256: 'b'.repeat(64), byteLength: 100, contentType: 'video/mp4', readyAt: now,
    }).returning();
    const scope = { product: 'studio' as const, tenantId, projectId };
    const contract = { productKey: 'studio' as const, tenantId, engagementId: engagement.id };
    const grant = {
      contractId: agreement.id, artifactId: artifact.artifactId, projectId, revisionId: artifact.revisionId,
      sha256: artifact.sha256, capabilities: ['transcription'], rightsUntil: '2026-12-20T00:00:00Z',
      retainUntil: '2026-12-19T00:00:00Z', evidenceRef: 'fixture-review:1', derivedReusePolicySha256: 'd'.repeat(64),
    };
    const use = { scope, contractId: agreement.id, artifactId: artifact.artifactId,
      capability: 'transcription', termsSha256: agreement.termsSha256 };
    const service = createStudioArtifactRightsService(database);
    await expect(service.canUse(use, now)).resolves.toBe(false);
    await expect(service.approve(contract, 'ops', { ...grant, sha256: 'c'.repeat(64) }, now)).rejects.toThrow('revision');
    await expect(service.approve(contract, 'ops', { ...grant, projectId: crypto.randomUUID() }, now)).rejects.toThrow('agreement');
    await expect(service.approve(contract, 'ops', { ...grant, rightsUntil: '2027-02-01T00:00:00Z' }, now)).rejects.toThrow('agreement');
    await service.approve(contract, 'ops', grant, now);
    await expect(service.canUse(use, now)).resolves.toBe(true);
    await expect(service.resolveUse(use, now)).resolves.toMatchObject({
      rightsDecisionId: expect.any(String), artifactId: artifact.artifactId, revisionId: artifact.revisionId,
      sha256: artifact.sha256, contentType: 'video/mp4', byteLength: artifact.byteLength,
    });
    await expect(service.resolveUse({ ...use, capability: 'video-analysis' }, now)).resolves.toBeNull();
    await expect(service.canUse({ ...use, capability: 'video-analysis' }, now)).resolves.toBe(false);
    await expect(service.canUse({ ...use, termsSha256: 'c'.repeat(64) }, now)).resolves.toBe(false);
    await expect(service.canUse({ ...use, scope: { ...scope, projectId: crypto.randomUUID() } }, now)).resolves.toBe(false);
    await expect(service.canUse(use, new Date(grant.retainUntil))).resolves.toBe(false);
    const profile = { operation: 'media-transcribe-v1' as const, provider: 'speech', modelVersion: '1', pipelineVersion: '1',
      parametersSha256: 'e'.repeat(64), reusePolicySha256: grant.derivedReusePolicySha256 };
    const plan = await planMediaDerivation(scope, {
      revision: { ...scope, artifactId: artifact.artifactId, revisionId: artifact.revisionId },
      storage: artifact.storage, byteLength: artifact.byteLength, contentType: artifact.contentType, sha256: artifact.sha256,
    }, profile);
    const [job] = await database.insert(sharedJobs).values({
      ...scope, operation: plan.admission.operation, idempotencyKey: plan.admission.idempotencyKey,
      requestSha256: plan.admission.requestSha256, inputs: plan.inputs, state: { status: 'completed', attempts: 1 },
    }).returning();
    const [derived] = await database.insert(privateArtifactRevisions).values({
      ...scope, idempotencyKey: derivedResultKey(job.id), storage: 'azure-blob',
      sha256: 'f'.repeat(64), byteLength: 10, contentType: 'application/json', readyAt: now,
    }).returning();
    const lineage = { sourceId: artifact.artifactId, jobId: job.id, profile };
    const derivedUse = { ...use, artifactId: derived.artifactId };
    await expect(service.canUse(derivedUse, now)).resolves.toBe(false);
    await expect(service.canReuseDerived(derivedUse, lineage, now)).resolves.toBe(true);
    expect(await readStudioRetentionOverview(database, now)).toEqual({
      totalRevisions: '2', retiredRevisions: '0', storageDeleteAccepted: '0', unreviewedRevisions: '1', derivedRevisions: '1', directRetentionReview: '0',
      revokedGrants: '0', expiredRightsGrants: '0',
    });
    expect(await readStudioRetentionOverview(database, new Date('2026-12-21T00:00:00Z'))).toMatchObject({
      directRetentionReview: '1', expiredRightsGrants: '1',
    });
    await expect(service.canReuseDerived(derivedUse, { ...lineage, profile: { ...profile, reusePolicySha256: 'a'.repeat(64) } }, now)).resolves.toBe(false);
    await expect(service.canReuseDerived(derivedUse, lineage, new Date(grant.retainUntil))).resolves.toBe(false);
    await database.update(sharedJobs).set({ state: { status: 'reconcile', attempts: 1 } }).where(eq(sharedJobs.id, job.id));
    await expect(service.canReuseDerived(derivedUse, lineage, now)).resolves.toBe(false);
    await database.update(sharedJobs).set({ state: { status: 'completed', attempts: 1 } }).where(eq(sharedJobs.id, job.id));
    await database.update(privateArtifactRevisions).set({ readyAt: null }).where(eq(privateArtifactRevisions.artifactId, artifact.artifactId));
    await expect(service.canUse(use, now)).resolves.toBe(false);
    await database.update(privateArtifactRevisions).set({ readyAt: now }).where(eq(privateArtifactRevisions.artifactId, artifact.artifactId));
    await service.revoke(contract, 'ops', { contractId: agreement.id, artifactId: artifact.artifactId, projectId }, now);
    await expect(service.canReuseDerived(derivedUse, lineage, now)).resolves.toBe(false);
    expect(await readStudioRetentionOverview(database, now)).toMatchObject({ revokedGrants: '1', directRetentionReview: '0' });
    await expect(service.canUse(use, now)).resolves.toBe(false);
    await expect(service.approve(contract, 'ops', grant, now)).rejects.toThrow('already exists');
  } finally {
    await fixture.client.close();
  }
});
