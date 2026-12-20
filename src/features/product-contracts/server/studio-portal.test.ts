/** @jest-environment node */
import { eq } from 'drizzle-orm';

import { externalIdentities, privateArtifactRevisions, productContracts, productContractUsage, productEngagements,
  projects, sharedJobs, studioArtifactRights, studioJobLinks, tenants } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { jobInputsDigest } from '@/shared/infrastructure/job-inputs';
import { linkStudioJob } from './studio-job-links';
import { readStudioPortal } from './studio-portal';

it('lists only named Studio agreements, scoped projects, reviewed media and agreement usage', async () => {
  const fixture = await enterprisePostgres([externalIdentities, productEngagements, productContracts, productContractUsage,
    privateArtifactRevisions, projects, sharedJobs, studioArtifactRights, studioJobLinks, tenants]);
  try {
    const { client, database } = fixture;
    await client.exec('CREATE TABLE saas_template.tenant_memberships (tenant_id uuid NOT NULL, user_id text NOT NULL)');
    const [tenant] = await database.insert(tenants).values({ name: 'Customer', slug: 'fixture' }).returning();
    const [project, unbound] = await database.insert(projects).values([
      { tenantId: tenant.id, name: 'Approved project', slug: 'approved' },
      { tenantId: tenant.id, name: 'Other project', slug: 'other' },
    ]).returning();
    await database.insert(externalIdentities).values([
      { userId: 'owner', provider: 'zitadel', subject: 'signer' },
      { userId: 'other', provider: 'zitadel', subject: 'other' },
      { userId: 'nonmember', provider: 'zitadel', subject: 'named-but-no-membership' },
    ]);
    await client.exec(`INSERT INTO saas_template.tenant_memberships VALUES ('${tenant.id}', 'owner'), ('${tenant.id}', 'other')`);
    const [engagement] = await database.insert(productEngagements).values({ tenantId: tenant.id, productKey: 'studio', engagementKey: 'fixture' }).returning();
    const now = new Date('2026-12-20T00:00:00Z');
    const terms = { legalVersion: 'v1', parties: 'Fixture', signatorySubject: 'signer', memberSubjects: ['named-but-no-membership'],
      studioProjectIds: [project.id], startsAt: '2026-01-01T00:00:00Z', endsAt: '2027-01-01T00:00:00Z', currency: 'USD',
      commitmentMinor: '100', minimumFundingMinor: '100', serviceFeeMinor: '0', spendingLimitMinor: '100',
      fundingMode: 'full_period', engagementType: 'fixed_project', capabilities: ['media-delivery'], rateVersion: 'r1',
      rightsAndData: 'Fixture rights', serviceAndCancellation: 'Fixture service' };
    const [agreement] = await database.insert(productContracts).values({ engagementId: engagement.id, version: 1, planVersionId: crypto.randomUUID(),
      terms, termsSha256: 'a'.repeat(64), status: 'active', createdBy: 'private-ops', acceptedAt: now, provisionedAt: now,
      startsAt: new Date(terms.startsAt), endsAt: new Date(terms.endsAt) }).returning();
    const [artifact, foreign] = await database.insert(privateArtifactRevisions).values([
      { tenantId: tenant.id, projectId: project.id, product: 'studio', idempotencyKey: 'private-key', storage: 'azure-blob', sha256: 'b'.repeat(64), byteLength: 10, contentType: 'image/png', readyAt: now },
      { tenantId: tenant.id, projectId: unbound.id, product: 'studio', idempotencyKey: 'foreign', storage: 'azure-blob', sha256: 'c'.repeat(64), byteLength: 10, contentType: 'image/png', readyAt: now },
    ]).returning();
    await database.insert(studioArtifactRights).values([artifact, foreign].map((item) => ({
      artifactId: item.artifactId, revisionId: item.revisionId, sha256: item.sha256, contractId: agreement.id, termsSha256: agreement.termsSha256,
      capabilities: ['media-delivery'], rightsUntil: new Date('2026-12-30'), retainUntil: new Date('2026-12-30'),
      evidenceRef: 'private-evidence', approvedBy: 'private-ops', approvedAt: now,
    })));
    await database.insert(productContractUsage).values({ contractId: agreement.id, requestKey: 'private-request', capability: 'image', reservedMinor: 10n, status: 'held' });
    const inputs = { version: 1 as const, artifacts: [{ role: 'source', artifactId: artifact.artifactId, revisionId: artifact.revisionId, sha256: artifact.sha256 }] };
    const requestSha256 = await jobInputsDigest(inputs);
    const [job, unlinked] = await database.insert(sharedJobs).values([
      { tenantId: tenant.id, projectId: project.id, product: 'studio', operation: 'media-preprocess-v1', idempotencyKey: 'private-job', requestSha256, inputs, state: { status: 'leased', attempts: 1, token: 'private-lease', expiresAt: 1 } },
      { tenantId: tenant.id, projectId: project.id, product: 'studio', operation: 'media-preprocess-v1', idempotencyKey: 'private-unlinked', requestSha256, inputs, state: { status: 'queued', attempts: 0, availableAt: 0 } },
    ]).returning();
    const scope = { tenantId: tenant.id, engagementId: engagement.id, productKey: 'studio' as const };
    const review = { contractId: agreement.id, jobId: job.id, capability: 'media-delivery', requestSha256, evidenceRef: 'private-review' };
    await expect(linkStudioJob(database, scope, 'private-ops', { ...review, requestSha256: 'f'.repeat(64) }, now)).rejects.toThrow('unavailable');
    await linkStudioJob(database, scope, 'private-ops', review, now);
    await expect(linkStudioJob(database, scope, 'private-ops', review, now)).rejects.toThrow('already linked');
    const listing = await readStudioPortal(database, 'owner', undefined, now);
    expect(listing).toMatchObject({ agreements: [{ contractId: agreement.id, active: true, role: 'signatory' }] });
    expect(await readStudioPortal(database, 'other', agreement.id, now)).toBeNull();
    expect(await readStudioPortal(database, 'nonmember', agreement.id, now)).toBeNull();
    const result = await readStudioPortal(database, 'owner', agreement.id, now);
    expect(result).toMatchObject({ projects: [{ id: project.id }], media: [{ artifactId: artifact.artifactId, canDownload: true }], activity: [{ capability: 'image', status: 'held' }] });
    expect(result).toMatchObject({ jobs: [{ id: job.id, status: 'leased' }] });
    expect(JSON.stringify(result)).not.toContain(unlinked.id);
    expect(JSON.stringify(result)).not.toMatch(/private-ops|private-key|private-evidence|private-request|private-lease|private-review|providerReceipt|pricingSnapshot/);
    expect(JSON.stringify(result)).not.toContain(foreign.artifactId);
    await database.update(studioArtifactRights).set({ revokedAt: now }).where(eq(studioArtifactRights.artifactId, artifact.artifactId));
    expect(await readStudioPortal(database, 'owner', agreement.id, now)).toMatchObject({ media: [], jobs: [] });
    await database.update(productContracts).set({ status: 'suspended' }).where(eq(productContracts.id, agreement.id));
    expect(await readStudioPortal(database, 'owner', agreement.id, now)).toMatchObject({ projects: [], media: [], activity: [] });
  } finally { await fixture.client.close(); }
});
