'use server';

import { revalidatePath } from 'next/cache';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { requirePermission } from '@/shared/lib/permissions';

import { createWorkspaceSpeechConnections } from './studio-speech-connections';
import { createWorkspaceSpeechRegistry } from './workspace-speech-registry';

async function authorize(tenant: string) {
  if (process.env.MKETY_WORKSPACE_VOICE_ADMIN_ENABLED !== 'true') throw new Error('Workspace Voice administration unavailable.');
  const actor = await requirePlatformControlAccess(tenant);
  await requirePermission(tenant, 'platform:plans');
  return actor;
}
const refresh = (tenant: string) => revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
export async function saveWorkspaceSpeechConnection(tenant: string, form: FormData) {
  const actor = await authorize(tenant);
  await withRequestDatabase(async (database) => {
    const id = form.get('connectionId');
    await createWorkspaceSpeechConnections(database).save({ resource: form.get('resource'), region: form.get('region'), apiKey: form.get('apiKey') },
      actor.userId, typeof id === 'string' && id.trim() ? id.trim() : undefined);
  });
  refresh(tenant);
}
export async function disableWorkspaceSpeechConnection(tenant: string, id: string) {
  const actor = await authorize(tenant);
  await withRequestDatabase(async (database) => { await createWorkspaceSpeechConnections(database).disable(id, actor.userId); });
  refresh(tenant);
}
export async function approveWorkspaceSpeechRoute(tenant: string, form: FormData) {
  const actor = await authorize(tenant);
  const raw = form.get('policy');
  if (typeof raw !== 'string' || raw.length > 12000) throw new Error('Speech policy unavailable.');
  await withRequestDatabase(async (database) => { await createWorkspaceSpeechRegistry(database).approve(JSON.parse(raw), actor.userId); });
  refresh(tenant);
}
export async function toggleWorkspaceSpeechRoute(tenant: string, id: string, enabled: boolean) {
  const actor = await authorize(tenant);
  await withRequestDatabase(async (database) => { await createWorkspaceSpeechRegistry(database).setEnabled(id, enabled, actor.userId); });
  refresh(tenant);
}
