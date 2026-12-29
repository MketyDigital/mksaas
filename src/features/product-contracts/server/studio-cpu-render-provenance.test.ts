/** @jest-environment node */
import { eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';

import { prepareStudioCpuRenderPlan } from '@/features/ai-runtime/server/studio-cpu-render-plan-store';
import { privateArtifactRevisions, productContracts, productContractUsage, productEngagements, sharedJobs, studioArtifactRights, studioCpuRenderPlans } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioArtifactRightsService } from './studio-artifact-rights';
import { studioCpuRenderOutputIdentity } from './studio-cpu-render-provenance';

test('binds the render receipt and private artifact to the same immutable job identity', () => {
  const scope = { tenantId: 'tenant', projectId: 'project', contractId: 'agreement', jobId: 'job' };
  const identity = studioCpuRenderOutputIdentity(scope);
  expect(identity.requestKey).toMatch(/^capability:[a-f0-9]{64}$/);
  expect(identity.artifactKey).toBe('studio-output:agreement:' + identity.requestKey.slice('capability:'.length));
  expect(studioCpuRenderOutputIdentity(scope)).toEqual(identity);
  for (const field of ['tenantId', 'projectId', 'contractId', 'jobId'] as const) {
    expect(studioCpuRenderOutputIdentity({ ...scope, [field]: 'different' }).requestKey).not.toBe(identity.requestKey);
  }
});

test('requires settled render provenance and current source rights before approval', async () => {
  const fixture = await enterprisePostgres([productEngagements, productContracts, productContractUsage, privateArtifactRevisions, sharedJobs]);
  try {
    const { database } = fixture;
    for (const migration of ['0059_studio_artifact_rights', '0060_studio_lineage_and_recovery', '0083_studio_cpu_render_plans', '0097_studio_export_lifecycle']) {
      const sql = readFileSync('src/shared/db/migrations/' + migration + '.sql', 'utf8');
      // The fixture uses the current artifact table definition; apply only
      // the render-plan addition, not the unrelated artifact constraint DDL.
      await fixture.client.exec(migration.startsWith('0060') || migration.startsWith('0097')
        ? sql.split('--> statement-breakpoint')[0] : sql);
    }
    const tenantId = crypto.randomUUID(), projectId = crypto.randomUUID();
    const now = new Date('2026-12-26T12:00:00Z');
    const terms = {
      legalVersion: 'v1', parties: 'Fixture', signatorySubject: 'signer', studioProjectIds: [projectId],
      startsAt: '2026-01-01T00:00:00Z', endsAt: '2027-01-01T00:00:00Z', currency: 'USD',
      commitmentMinor: '100', minimumFundingMinor: '100', serviceFeeMinor: '0', spendingLimitMinor: '100',
      fundingMode: 'full_period', engagementType: 'fixed_project', capabilities: ['video-render'],
      rateVersion: 'r1', rightsAndData: 'Fixture rights', serviceAndCancellation: 'Fixture support',
    };
    const [engagement] = await database.insert(productEngagements).values({
      tenantId, productKey: 'studio', engagementKey: 'fixture',
    }).returning();
    const [agreement] = await database.insert(productContracts).values({
      engagementId: engagement.id, version: 1, planVersionId: crypto.randomUUID(), terms,
      termsSha256: 'a'.repeat(64), status: 'active', createdBy: 'ops', acceptedAt: now, provisionedAt: now,
      startsAt: new Date(terms.startsAt), endsAt: new Date(terms.endsAt),
    }).returning();
    const scope = { product: 'studio' as const, tenantId, projectId };
    const contract = { productKey: 'studio' as const, tenantId, engagementId: engagement.id };
    const rights = createStudioArtifactRightsService(database);
    const [source] = await database.insert(privateArtifactRevisions).values({
      ...scope, idempotencyKey: 'fixture-source', storage: 'azure-blob', sha256: 'b'.repeat(64),
      byteLength: 100, contentType: 'video/mp4', readyAt: now,
    }).returning();
    const grant = { contractId: agreement.id, projectId, artifactId: source.artifactId, revisionId: source.revisionId,
      sha256: source.sha256, capabilities: ['video-render'], rightsUntil: '2026-12-30T00:00:00Z',
      retainUntil: '2026-12-30T00:00:00Z', evidenceRef: 'fixture:source' };
    await rights.approve(contract, 'ops', grant, now);
    const sourceGrant = await rights.resolveUse({ scope, contractId: agreement.id, artifactId: source.artifactId,
      capability: 'video-render', termsSha256: agreement.termsSha256 }, now);
    if (!sourceGrant) throw new Error('Fixture source unavailable.');
    const prepared = await prepareStudioCpuRenderPlan({ tenantId, projectId, contractId: agreement.id,
      request: { operation: 'compress', quality: 'standard', source: { artifactId: source.artifactId,
        revisionId: source.revisionId, sha256: source.sha256, rightsDecisionId: sourceGrant.rightsDecisionId, durationMs: 2000 } } });
    const [job] = await database.insert(sharedJobs).values({ ...scope, operation: prepared.admission.operation,
      idempotencyKey: prepared.admission.idempotencyKey, requestSha256: prepared.requestSha256,
      inputs: prepared.inputs, state: { status: 'completed', attempts: 1 } }).returning();
    const identity = studioCpuRenderOutputIdentity({ tenantId, projectId, contractId: agreement.id, jobId: job.id });
    const [output] = await database.insert(privateArtifactRevisions).values({ ...scope, idempotencyKey: identity.artifactKey,
      storage: 'azure-blob', sha256: 'c'.repeat(64), byteLength: 80, contentType: 'video/mp4', readyAt: now }).returning();
    await database.insert(studioCpuRenderPlans).values({ jobId: job.id, contractId: agreement.id,
      plan: prepared.plan, planSha256: prepared.planSha256, completedAt: now, result: { artifactId: output.artifactId,
        status: 'rights-review-required', sha256: output.sha256, contentType: 'video/mp4', durationMs: 2000,
        version: 'cpu-processing-v1', compute: 'cpu' } });
    const price = { projectId, rateVersion: 'r1', routeId: 'fixture', provider: 'studio-cpu',
      deployment: 'fixture', version: 'cpu-processing-v1',
      meters: [{ meter: 'cpu-seconds', maxQuantity: '10', minorPerUnit: '2', providerUsdMicrosPerUnit: '3' }] };
    const receipt = { routeId: price.routeId, provider: price.provider, deployment: price.deployment, version: price.version,
      usage: { status: 'reported', units: [{ meter: 'cpu-seconds', quantity: '4' }] } };
    const [usage] = await database.insert(productContractUsage).values({ contractId: agreement.id,
      requestKey: identity.requestKey, capability: 'video-render', status: 'held', reservedMinor: 20n,
      reservedProviderCostUsdMicros: 30n, pricingSnapshot: price, providerReceipt: receipt }).returning();
    const outputGrant = { ...grant, artifactId: output.artifactId, revisionId: output.revisionId,
      sha256: output.sha256, evidenceRef: 'fixture:output' };
    await expect(rights.approve(contract, 'ops', outputGrant, now)).rejects.toThrow('settlement');
    await database.update(productContractUsage).set({ status: 'settled', actualMinor: 8n,
      actualProviderCostUsdMicros: 12n }).where(eq(productContractUsage.id, usage.id));
    await database.update(studioArtifactRights).set({ revokedAt: now })
      .where(eq(studioArtifactRights.id, sourceGrant.rightsDecisionId));
    await expect(rights.approve(contract, 'ops', outputGrant, now)).rejects.toThrow('source rights');
    await database.update(studioArtifactRights).set({ revokedAt: null })
      .where(eq(studioArtifactRights.id, sourceGrant.rightsDecisionId));
    await expect(rights.approve(contract, 'ops', outputGrant, now)).resolves.toBeUndefined();
  } finally { await fixture.client.close(); }
});
