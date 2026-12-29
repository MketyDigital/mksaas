'use server';

import { revalidatePath } from 'next/cache';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { requirePermission } from '@/shared/lib/permissions';

import { createStudioImageRegistry } from './studio-image-registry';

export async function approveStudioImageRoute(tenant: string, form: FormData) {
  await withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    const raw = form.get('policy');
    if (typeof raw !== 'string' || raw.length > 12000) throw new Error('Studio image policy unavailable.');
    await createStudioImageRegistry(database).approve(JSON.parse(raw), actor.userId);
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}

export async function setStudioImageRouteEnabled(tenant: string, id: string, enabled: boolean) {
  await withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    await createStudioImageRegistry(database).setEnabled(id, enabled, actor.userId);
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}
