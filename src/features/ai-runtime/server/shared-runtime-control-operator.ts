'use server';

import { revalidatePath } from 'next/cache';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { createSharedRuntimeControls } from '@/shared/infrastructure/shared-runtime-controls';
import { requirePermission } from '@/shared/lib/permissions';

export async function saveSharedRuntimeControl(tenant: string, form: FormData) {
  await withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    const raw = form.get('policy');
    if (typeof raw !== 'string' || raw.length > 4000) throw new Error('Scoped policy unavailable.');
    await createSharedRuntimeControls(database).save(JSON.parse(raw), actor.userId);
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}
