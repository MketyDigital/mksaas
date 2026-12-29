'use server';

import { revalidatePath } from 'next/cache';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { requirePermission } from '@/shared/lib/permissions';

import { createStudioRetirementService } from './studio-retirement';

/** Deliberate retirement only. Storage deletion is not exposed as an action. */
export async function reviewStudioRetirement(tenant: string, form: FormData) {
  if (process.env.MKETY_STUDIO_RETIREMENT_REVIEW_ENABLED !== 'true') throw new Error('Studio retirement is disabled.');
  await withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    const raw = form.get('review');
    if (typeof raw !== 'string' || raw.length > 6000) throw new Error('Studio retirement review unavailable.');
    await createStudioRetirementService(database).retire(JSON.parse(raw), actor.userId);
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}
