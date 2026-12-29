'use server';

import { revalidatePath } from 'next/cache';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { requirePermission } from '@/shared/lib/permissions';

import { createStudioVideoRequests } from './studio-video-requests';

export async function reviewStudioVideoRequest(tenant:string,form:FormData){
  await withRequestDatabase(async database=>{
    const actor=await requirePlatformControlAccess(tenant);
    await requirePermission(tenant,'platform:plans');
    const action=form.get('operation');
    await createStudioVideoRequests(database).review({action,id:form.get('id'),evidenceRef:form.get('evidenceRef'),
      ...(action==='queue'?{approvalId:form.get('approvalId')}:{})},actor.userId,AbortSignal.timeout(10000));
  });
  revalidatePath('/ops/'+tenant+'/platform-control/ai-operations');
}
