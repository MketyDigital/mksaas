'use server';

import { revalidatePath } from 'next/cache';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { requirePermission } from '@/shared/lib/permissions';

import { createStudioLanguageRegistry } from './studio-language-registry';

export async function approveStudioLanguageRoute(tenant: string, form: FormData) {
  await withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    const raw = form.get('policy');
    if (typeof raw !== 'string' || raw.length > 12_000) throw new Error('Studio policy unavailable.');
    await createStudioLanguageRegistry(database).approve(JSON.parse(raw), actor.userId);
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}

export async function setStudioLanguageRouteEnabled(tenant: string, id: string, enabled: boolean) {
  await withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    await createStudioLanguageRegistry(database).setEnabled(id, enabled, actor.userId);
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}
