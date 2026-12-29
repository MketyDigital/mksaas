'use server';

import { revalidatePath } from 'next/cache';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { requirePermission } from '@/shared/lib/permissions';

import { reconcileStudioCancellation } from './studio-cancellation-reconciliation';
import { createStudioMediaPolicies } from './studio-media-policies';

async function operate(tenant: string, form: FormData, action: 'approve' | 'enable' | 'disable' | 'evidence') {
  await withRequestDatabase(async database => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    const service = createStudioMediaPolicies(database);
    const raw = form.get('policy');
    if (action === 'approve' || action === 'evidence') {
      if (typeof raw !== 'string' || raw.length > 16000) throw new Error('Invalid media review.');
      const input: unknown = JSON.parse(raw);
      if (action === 'approve') await service.approve(input, actor.userId);
      else await service.recordIndexEvidence(input, actor.userId);
    } else {
      const id = form.get('id');
      if (typeof id !== 'string') throw new Error('Invalid media policy.');
      await service.setEnabled(id, action === 'enable', actor.userId);
    }
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}
export async function approveStudioMediaPolicy(tenant: string, form: FormData) { await operate(tenant, form, 'approve'); }
export async function enableStudioMediaPolicy(tenant: string, id: string, form: FormData) {
  form.set('id', id); await operate(tenant, form, 'enable');
}
export async function disableStudioMediaPolicy(tenant: string, id: string, form: FormData) {
  form.set('id', id); await operate(tenant, form, 'disable');
}
export async function reviewStudioIndexEvidence(tenant: string, form: FormData) { await operate(tenant, form, 'evidence'); }

export async function reviewStudioCancellation(tenant: string, form: FormData) {
  await withRequestDatabase(async database => {
    const actor = await requirePlatformControlAccess(tenant);
    await requirePermission(tenant, 'platform:plans');
    const raw = form.get('policy');
    if (typeof raw !== 'string' || raw.length > 2048) throw new Error('Invalid cancellation review.');
    await reconcileStudioCancellation(database, JSON.parse(raw), actor.userId);
  });
  revalidatePath('/ops/' + tenant + '/platform-control/ai-operations');
}
