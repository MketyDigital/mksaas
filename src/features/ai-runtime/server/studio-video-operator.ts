'use server';

import { revalidatePath } from 'next/cache';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { requirePermission } from '@/shared/lib/permissions';

import { createStudioVideoApprovals } from './studio-video-approvals';

export async function approveStudioVideoPolicy(tenant:string,form:FormData){
  await withRequestDatabase(async database=>{
    const actor=await requirePlatformControlAccess(tenant);
    await requirePermission(tenant,'platform:plans');
    const raw=form.get('policy');
    if(typeof raw!=='string'||raw.length>12000)throw new Error('Video approval unavailable.');
    await createStudioVideoApprovals(database).approve(JSON.parse(raw),actor.userId);
  });
  revalidatePath('/ops/'+tenant+'/platform-control/ai-operations');
}
export async function setStudioVideoPolicyEnabled(tenant:string,id:string,enabled:boolean){
  await withRequestDatabase(async database=>{
    const actor=await requirePlatformControlAccess(tenant);
    await requirePermission(tenant,'platform:plans');
    await createStudioVideoApprovals(database).setEnabled(id,enabled,actor.userId);
  });
  revalidatePath('/ops/'+tenant+'/platform-control/ai-operations');
}
