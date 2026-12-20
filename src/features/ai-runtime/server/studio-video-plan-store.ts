import { and, eq } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { sharedJobs, studioVideoPlans } from '@/shared/db/schema';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';

import { prepareStudioVideoPlan, type StudioVideoPlan } from './studio-video-plan';

/** Internal only. Caller must load current contract, safety/rights and
 * licensed policy from trusted records. No client-supplied approvals. */
export async function enqueueStudioVideo(database:Database,raw:unknown,authorize:(plan:StudioVideoPlan)=>Promise<void>) {
  const prepared=await prepareStudioVideoPlan(raw);
  await authorize(prepared.plan);
  return database.transaction(async tx=>{
    await authorize(prepared.plan);
    const jobs=createPostgresJobDelivery(tx,{maxAttempts:3,leaseMs:600000,retryDelayMs:30000});
    const job=await jobs.submit({...prepared.admission,inputs:prepared.inputs});
    await tx.insert(studioVideoPlans).values({jobId:job.id,contractId:prepared.plan.contractId,planSha256:prepared.planSha256,plan:prepared.plan})
      .onConflictDoNothing();
    const [stored]=await tx.select().from(studioVideoPlans).where(eq(studioVideoPlans.jobId,job.id));
    if(!stored||stored.contractId!==prepared.plan.contractId||stored.planSha256!==prepared.planSha256)throw new Error('Video operation conflict.');
    return {jobId:job.id,status:job.state.status};
  });
}
export async function loadStudioVideoPlan(database:Database,jobId:string,tenantId:string,projectId:string) {
  const [row]=await database.select({stored:studioVideoPlans,job:sharedJobs}).from(studioVideoPlans)
    .innerJoin(sharedJobs,eq(sharedJobs.id,studioVideoPlans.jobId)).where(and(eq(sharedJobs.id,jobId),eq(sharedJobs.tenantId,tenantId),
      eq(sharedJobs.projectId,projectId),eq(sharedJobs.product,'studio'),eq(sharedJobs.operation,'studio-video-v1')));
  if(!row)return null;
  const result=await prepareStudioVideoPlan(row.stored.plan);
  if(result.plan.request.scope.tenantId!==tenantId||result.plan.request.scope.projectId!==projectId||row.stored.contractId!==result.plan.contractId||row.stored.planSha256!==result.planSha256||
    row.job.requestSha256!==result.admission.requestSha256||row.job.idempotencyKey!==result.admission.idempotencyKey)throw new Error('Video plan integrity mismatch.');
  return result;
}
