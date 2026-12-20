import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContracts, productEngagements, projects, sharedJobs, studioArtifactRights, studioJobLinks } from '@/shared/db/schema';
import { jobInputsDigest, jobInputsSchema } from '@/shared/infrastructure/job-inputs';

import type { ContractScope } from './service';
import { productTerms } from './terms';

const inputSchema = z.strictObject({
  contractId: z.uuid(), jobId: z.uuid(), capability: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  requestSha256: z.string().regex(/^[a-f0-9]{64}$/), evidenceRef: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/),
});
type Job = typeof sharedJobs.$inferSelect;
type DB = Pick<Database, 'select'>;

/** Fail closed on missing/unpinned sources, changed grant, and stale rights.
 * A tracking link is not a dispatch authorization or commercial receipt. */
export async function studioJobInputsVisible(database: DB, job: Job, contractId: string, termsSha256: string, capability: string, now: Date) {
  const manifest = jobInputsSchema.safeParse(job.inputs);
  if (!manifest.success || !manifest.data.artifacts.length || await jobInputsDigest(manifest.data) !== job.requestSha256) return false;
  for (const source of manifest.data.artifacts) {
    const [row] = await database.select({ artifact: privateArtifactRevisions, grant: studioArtifactRights }).from(privateArtifactRevisions)
      .innerJoin(studioArtifactRights, and(eq(studioArtifactRights.artifactId, privateArtifactRevisions.artifactId), eq(studioArtifactRights.contractId, contractId)))
      .where(and(eq(privateArtifactRevisions.artifactId, source.artifactId), eq(privateArtifactRevisions.tenantId, job.tenantId),
        eq(privateArtifactRevisions.projectId, job.projectId), eq(privateArtifactRevisions.product, 'studio')));
    if (!row || !row.artifact.readyAt || row.artifact.retiredAt || row.artifact.revisionId !== source.revisionId ||
      row.artifact.sha256 !== source.sha256 || row.grant.revisionId !== source.revisionId || row.grant.sha256 !== source.sha256 ||
      row.grant.termsSha256 !== termsSha256 || row.grant.revokedAt || row.grant.approvedAt > now ||
      row.grant.rightsUntil <= now || row.grant.retainUntil <= now || !Array.isArray(row.grant.capabilities) ||
      !row.grant.capabilities.includes(capability)) return false;
  }
  return true;
}

/** Ops explicitly reviews evidence tying a real shared job to one agreement.
 * Existing unbound jobs are never automatically assigned; no worker calls. */
export function linkStudioJob(database: Database, scope: ContractScope, actor: string, raw: unknown, now = new Date()) {
  const input = inputSchema.parse(raw);
  if (scope.productKey !== 'studio' || !actor) throw new Error('Studio job review unavailable.');
  return database.transaction(async (tx) => {
    const [engagement] = await tx.select().from(productEngagements).where(and(eq(productEngagements.id, scope.engagementId),
      eq(productEngagements.tenantId, scope.tenantId), eq(productEngagements.productKey, 'studio'))).for('update');
    if (!engagement) throw new Error('Studio job review unavailable.');
    const [agreement] = await tx.select().from(productContracts).where(and(eq(productContracts.id, input.contractId),
      eq(productContracts.engagementId, engagement.id)));
    const [job] = await tx.select().from(sharedJobs).where(and(eq(sharedJobs.id, input.jobId),
      eq(sharedJobs.tenantId, scope.tenantId), eq(sharedJobs.product, 'studio'))).for('update');
    if (!agreement || agreement.status !== 'active' || !agreement.acceptedAt || !agreement.provisionedAt ||
      agreement.startsAt > now || agreement.endsAt <= now || !job || job.requestSha256 !== input.requestSha256) throw new Error('Studio job review unavailable.');
    const terms = productTerms.parse(agreement.terms);
    const [project] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, job.projectId), eq(projects.tenantId, scope.tenantId)));
    if (!project || !terms.studioProjectIds?.includes(project.id) || !terms.capabilities.includes(input.capability) ||
      !await studioJobInputsVisible(tx, job, agreement.id, agreement.termsSha256, input.capability, now)) throw new Error('Studio job rights unavailable.');
    const [link] = await tx.insert(studioJobLinks).values({ ...input, termsSha256: agreement.termsSha256, approvedBy: actor, approvedAt: now })
      .onConflictDoNothing().returning({ jobId: studioJobLinks.jobId });
    if (!link) throw new Error('Studio job already linked.');
    return link;
  });
}
