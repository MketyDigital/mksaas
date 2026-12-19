'use server';
import { revalidatePath } from 'next/cache';
import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { requirePermission } from '@/shared/lib/permissions';
import { createStudioSpeechRegistry } from './studio-speech-registry';
export async function approveStudioSpeechRoute(tenant: string, form: FormData) {
  await withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    const raw = form.get('policy');
    if (typeof raw !== 'string' || raw.length > 12000) throw new Error('Speech policy unavailable.');
    await createStudioSpeechRegistry(database).approve(JSON.parse(raw), actor.userId);
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}
export async function setStudioSpeechRouteEnabled(tenant: string, id: string, enabled: boolean) {
  await withRequestDatabase(async (database) => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    await createStudioSpeechRegistry(database).setEnabled(id, enabled, actor.userId);
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}
