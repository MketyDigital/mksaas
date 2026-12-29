'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { requirePermission } from '@/shared/lib/permissions';

import { createProductContractService } from './service';
import { reviewStudioBrief } from './studio-briefs';
import { linkStudioJob } from './studio-job-links';
import { createStudioArtifactRightsService } from './studio-artifact-rights';

async function authorize(tenant: string) {
  if (process.env.MKETY_STUDIO_CONTRACT_ADMIN_ENABLED !== 'true') throw new Error('Studio contract administration unavailable.');
  const actor = await requirePlatformControlAccess(tenant);
  await requirePermission(tenant, 'platform:plans');
  return actor;
}
const uuid = z.uuid();
const text = z.string().min(1).max(64000);
const scopeFrom = (form: FormData) => ({ productKey: 'studio' as const,
  tenantId: uuid.parse(form.get('tenantId')), engagementId: uuid.parse(form.get('engagementId')) });
const refresh = (tenant: string) => revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');

export async function draftStudioAgreement(tenant: string, form: FormData) {
  const actor = await authorize(tenant);
  await withRequestDatabase(async (database) => {
    const service = createProductContractService(database);
    const scope = await service.openEngagement(uuid.parse(form.get('tenantId')), 'studio',
      z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/).parse(form.get('engagementKey')));
    await service.draft(scope, actor.userId, JSON.parse(text.parse(form.get('terms'))));
  });
  refresh(tenant);
}
export async function transitionStudioAgreement(tenant: string, form: FormData) {
  const actor = await authorize(tenant);
  const scope = scopeFrom(form);
  const contractId = uuid.parse(form.get('contractId'));
  const action = z.enum(['offer', 'provision', 'suspend']).parse(form.get('operation'));
  await withRequestDatabase(async (database) => {
    const service = createProductContractService(database);
    if (action === 'offer') await service.offer(scope, contractId, actor.userId);
    else if (action === 'provision') await service.provision(scope, contractId, actor.userId);
    else await service.suspend(scope, contractId, actor.userId);
  });
  refresh(tenant);
}
export async function reviewStudioUploadRights(tenant: string, form: FormData) {
  const actor = await authorize(tenant);
  const scope = scopeFrom(form);
  await withRequestDatabase(async (database) => {
    await createStudioArtifactRightsService(database).approve(scope, actor.userId, JSON.parse(text.parse(form.get('review'))));
  });
  refresh(tenant);
}

export async function reviewStudioJobLink(tenant: string, form: FormData) {
  const actor = await authorize(tenant);
  const scope = scopeFrom(form);
  const review = JSON.parse(text.parse(form.get('review'))) as unknown;
  await withRequestDatabase(async (database) => {
    await linkStudioJob(database, scope, actor.userId, review);
  });
  refresh(tenant);
}

export async function transitionStudioBrief(tenant: string, form: FormData) {
  const actor = await authorize(tenant);
  if (process.env.MKETY_STUDIO_BRIEFS_ENABLED !== 'true') throw new Error('Studio brief review unavailable.');
  const briefId = uuid.parse(form.get('briefId'));
  const operation = z.enum(['review', 'close']).parse(form.get('operation'));
  await withRequestDatabase(async (database) => { await reviewStudioBrief(database, actor.userId, briefId, operation); });
  refresh(tenant);
}
