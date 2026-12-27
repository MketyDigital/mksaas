import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import type { Database } from '@/shared/db';
import {
  externalIdentities, privateArtifactRevisions, productContracts, productContractUsage, productEngagements, projects, sharedJobs,
  studioArtifactRights, studioCpuRenderPlans, studioJobLinks, studioLargeUploadSessions, tenantMemberships, tenants,
} from '@/shared/db/schema';
import { studioDirectMediaEnabled } from '@/shared/infrastructure/studio-direct-upload';
import { studioResumableUploadByteLimit } from '@/shared/infrastructure/studio-upload-limits';
import { studioExportState } from '@/shared/media/studio-export-state';

import { studioJobInputsVisible } from './studio-job-links';
import { readStudioUploadUsage } from './studio-upload-admission';
import { productTerms, studioContractRole } from './terms';

/** Read-only customer projection. A Studio-session user must have one
 * unambiguous ZITADEL subject, membership, and a named seat in this version.
 * Never list project-wide jobs or storage objects without agreement binding. */
export async function readStudioPortal(database: Database, userId: string, contractId?: string, now = new Date()) {
  const subjects = await database.select({ subject: externalIdentities.subject }).from(externalIdentities)
    .where(and(eq(externalIdentities.userId, userId), eq(externalIdentities.provider, 'zitadel'))).limit(2);
  if (subjects.length !== 1) return null;
  const subject = subjects[0]!.subject;
  const rows = await database.select({ contract: productContracts, engagementId: productEngagements.id,
    tenantId: productEngagements.tenantId, tenantName: tenants.name })
    .from(productEngagements)
    .innerJoin(productContracts, eq(productContracts.engagementId, productEngagements.id))
    .innerJoin(tenantMemberships, and(eq(tenantMemberships.tenantId, productEngagements.tenantId), eq(tenantMemberships.userId, userId)))
    .innerJoin(tenants, eq(tenants.id, productEngagements.tenantId))
    .where(and(eq(productEngagements.productKey, 'studio'),
      inArray(productContracts.status, ['offered', 'accepted', 'active', 'suspended']),
      sql`(${productContracts.terms}->>'signatorySubject' = ${subject} OR ${productContracts.terms}->'memberSubjects' ? ${subject}::text)`,
      contractId ? eq(productContracts.id, contractId) : undefined))
    .orderBy(desc(productContracts.version), desc(productContracts.id)).limit(contractId ? 2 : 51);
  const eligible = rows.flatMap((row) => {
    const terms = productTerms.safeParse(row.contract.terms);
    if (!terms.success || (row.contract.status === 'offered' && terms.data.providerCostLimitUsdMicros !== undefined)) return [];
    const role = studioContractRole(terms.data, subject);
    if (!role || (role === 'member' && row.contract.status !== 'active')) return [];
    const active = row.contract.status === 'active' && Boolean(row.contract.acceptedAt && row.contract.provisionedAt) &&
      row.contract.startsAt <= now && row.contract.endsAt > now;
    return [{ ...row, terms: terms.data, role, active }];
  });
  const projectAgreement = (row: typeof eligible[number]) => ({
    contractId: row.contract.id, engagementId: row.engagementId, tenantName: row.tenantName,
    version: row.contract.version, status: row.contract.status, role: row.role,
    active: row.active, endsAt: row.contract.endsAt,
  });
  if (!contractId) return { agreements: eligible.slice(0, 50).map(projectAgreement), truncated: rows.length > 50 };
  if (eligible.length !== 1) return null;
  const row = eligible[0]!;
  const agreement = projectAgreement(row);
  if (!row.active || !row.terms.studioProjectIds?.length) return { agreement, projects: [], media: [], activity: [], jobs: [] };
  const allowedProjects = await database.select({ id: projects.id, name: projects.name }).from(projects)
    .where(and(eq(projects.tenantId, row.tenantId), inArray(projects.id, row.terms.studioProjectIds)));
  const projectIds = allowedProjects.map(({ id }) => id);
  if (!projectIds.length) return { agreement, projects: [], media: [], activity: [], jobs: [] };
  const media = await database.select({
    artifactId: privateArtifactRevisions.artifactId, projectId: privateArtifactRevisions.projectId,
    contentType: privateArtifactRevisions.contentType, byteLength: privateArtifactRevisions.byteLength,
    createdAt: privateArtifactRevisions.createdAt, capabilities: studioArtifactRights.capabilities,
  }).from(privateArtifactRevisions)
    .innerJoin(studioArtifactRights, and(eq(studioArtifactRights.artifactId, privateArtifactRevisions.artifactId),
      eq(studioArtifactRights.contractId, row.contract.id), eq(studioArtifactRights.revisionId, privateArtifactRevisions.revisionId),
      eq(studioArtifactRights.sha256, privateArtifactRevisions.sha256),
      eq(studioArtifactRights.termsSha256, row.contract.termsSha256)))
    .where(and(eq(privateArtifactRevisions.tenantId, row.tenantId), eq(privateArtifactRevisions.product, 'studio'),
      inArray(privateArtifactRevisions.projectId, projectIds), isNotNull(privateArtifactRevisions.readyAt),
      isNull(privateArtifactRevisions.retiredAt), isNull(studioArtifactRights.revokedAt),
      lte(studioArtifactRights.approvedAt, now), gt(studioArtifactRights.rightsUntil, now), gt(studioArtifactRights.retainUntil, now)))
    .orderBy(desc(privateArtifactRevisions.createdAt), desc(privateArtifactRevisions.artifactId)).limit(100);
  const linkedJobs = await database.select({ job: sharedJobs, capability: studioJobLinks.capability, approvedAt: studioJobLinks.approvedAt })
    .from(studioJobLinks).innerJoin(sharedJobs, and(eq(sharedJobs.id, studioJobLinks.jobId), eq(sharedJobs.requestSha256, studioJobLinks.requestSha256)))
    .where(and(eq(studioJobLinks.contractId, row.contract.id), eq(studioJobLinks.termsSha256, row.contract.termsSha256),
      eq(sharedJobs.tenantId, row.tenantId), eq(sharedJobs.product, 'studio'), inArray(sharedJobs.projectId, projectIds), lte(studioJobLinks.approvedAt, now)))
    .orderBy(desc(studioJobLinks.approvedAt), desc(sharedJobs.id)).limit(20);
  const jobs = [];
  for (const { job, capability, approvedAt } of linkedJobs) {
    if (!row.terms.capabilities.includes(capability) || !await studioJobInputsVisible(database, job, row.contract.id, row.contract.termsSha256, capability, now)) continue;
    jobs.push({ id: job.id, projectId: job.projectId, capability, status: job.state.status, approvedAt });
  }
  // Contract usage is not queue state. Expose neither provider evidence nor lease tokens.
  const activity = await database.select({ id: productContractUsage.id, capability: productContractUsage.capability,
    status: productContractUsage.status }).from(productContractUsage)
    .where(eq(productContractUsage.contractId, row.contract.id)).orderBy(desc(productContractUsage.id)).limit(100);
  const uploadAllowance = row.terms.studioUploads && row.terms.capabilities.includes('media-upload') ? {
    ...row.terms.studioUploads, maxFileBytes: studioDirectMediaEnabled() ? row.terms.studioUploads.maxFileBytes : Math.min(row.terms.studioUploads.maxFileBytes, studioResumableUploadByteLimit()), used: await readStudioUploadUsage(database, row.tenantId, row.contract.id),
  } : null;
  const rangeEnabled = process.env.MKETY_STUDIO_RANGE_MEDIA_ENABLED === 'true';
  const downloadEnabled = process.env.MKETY_STUDIO_STREAM_DOWNLOAD_ENABLED === 'true';
  const rangeIds = new Set<string>();
  if ((rangeEnabled || downloadEnabled) && process.env.MKETY_STUDIO_MEDIA_DELIVERY_ENABLED === 'true' &&
      process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED === 'true' && media.length) {
    const direct = await database.select({ artifactId: studioLargeUploadSessions.artifactId }).from(studioLargeUploadSessions)
      .where(and(eq(studioLargeUploadSessions.contractId, row.contract.id), eq(studioLargeUploadSessions.tenantId, row.tenantId),
        eq(studioLargeUploadSessions.status, 'promoted'), inArray(studioLargeUploadSessions.artifactId, media.map(item => item.artifactId))));
    for (const item of direct) if (item.artifactId) rangeIds.add(item.artifactId);
    if (process.env.MKETY_STUDIO_LARGE_EXPORT_ENABLED === 'true') {
      const visible = new Set(media.map(item => item.artifactId));
      const exported = await database.select({ state: studioCpuRenderPlans.exportState }).from(studioCpuRenderPlans)
        .innerJoin(sharedJobs, eq(sharedJobs.id, studioCpuRenderPlans.jobId))
        .where(and(eq(studioCpuRenderPlans.contractId, row.contract.id), eq(sharedJobs.tenantId, row.tenantId),
          eq(sharedJobs.product, 'studio'), eq(sharedJobs.operation, 'studio-cpu-render-v1'),
          sql`${sharedJobs.state}->>'status' = 'completed'`, sql`${studioCpuRenderPlans.exportState}->>'phase' = 'published'`,
          inArray(sql<string>`${studioCpuRenderPlans.exportState}->>'artifactId'`, [...visible])));
      for (const item of exported) {
        const state = studioExportState.safeParse(item.state);
        if (state.success && state.data.phase === 'published' && visible.has(state.data.artifactId)) rangeIds.add(state.data.artifactId);
      }
    }
  }
  const canDeliver = (capabilities: unknown) => row.terms.capabilities.includes('media-delivery') &&
    Array.isArray(capabilities) && capabilities.includes('media-delivery');
  return { agreement, jobs, uploadAllowance, uploadResumeScope: uploadAllowance ? createHash('sha256').update(JSON.stringify([userId,row.contract.id])).digest('hex') : undefined, projects: allowedProjects, media: media.map(({ capabilities, ...item }) => ({
    ...item, canRangePreview: rangeEnabled && rangeIds.has(item.artifactId) && item.contentType === 'video/mp4' && canDeliver(capabilities),
    canStreamDownload: downloadEnabled && rangeIds.has(item.artifactId) && item.contentType === 'video/mp4' && canDeliver(capabilities),
    canDownload: row.terms.capabilities.includes('media-delivery') &&
      Array.isArray(capabilities) && capabilities.includes('media-delivery') &&
      (['image/png', 'audio/wav', 'audio/mpeg'].includes(item.contentType) || (item.contentType === 'video/mp4' && process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED === 'true' &&
        (item.byteLength <= 24_000_000 || (item.byteLength <= 96_000_000 && process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED === 'true')))),
  })), activity, tenantId: row.tenantId, capabilities: row.terms.capabilities };
}
