import { and, eq } from 'drizzle-orm';

import { createProductContractService } from '@/features/product-contracts/server/service';
import type { Database } from '@/shared/db';
import { productEngagements, sharedJobs, studioVideoPlans } from '@/shared/db/schema';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';

import { supportedStudioVideoDuration } from './studio-video-duration';
import { prepareStudioVideoPlan, type StudioVideoPlan } from './studio-video-plan';

export async function persistStudioVideoPlan(database:Pick<Database,'insert'|'select'>,prepared:Awaited<ReturnType<typeof prepareStudioVideoPlan>>,jobs:Pick<ReturnType<typeof createPostgresJobDelivery>,'submit'>){
  const job=await jobs.submit({...prepared.admission,inputs:prepared.inputs});
  await database.insert(studioVideoPlans).values({jobId:job.id,contractId:prepared.plan.contractId,planSha256:prepared.planSha256,plan:prepared.plan}).onConflictDoNothing();
  const [stored]=await database.select().from(studioVideoPlans).where(eq(studioVideoPlans.jobId,job.id));
  if(!stored||stored.contractId!==prepared.plan.contractId||stored.planSha256!==prepared.planSha256)throw new Error('Video operation conflict.');
  return {jobId:job.id,status:job.state.status};
}

/** Internal only. Caller must load current contract, safety/rights and
 * licensed policy from trusted records. No client-supplied approvals. */
export async function enqueueStudioVideo(database:Database,raw:unknown,authorize:(plan:StudioVideoPlan)=>Promise<void>) {
  const prepared=await prepareStudioVideoPlan(raw);
  if(!supportedStudioVideoDuration(prepared.plan.request.mode==='video'?prepared.plan.request.sourceDurationMs:prepared.plan.request.durationMs))throw new Error('Video duration unavailable.');
  await authorize(prepared.plan);
  return database.transaction(async tx=>{
    await authorize(prepared.plan);
    const [engagement]=await tx.select({id:productEngagements.id}).from(productEngagements).where(and(
      eq(productEngagements.id,prepared.plan.contract.engagementId),eq(productEngagements.tenantId,prepared.plan.contract.tenantId),
      eq(productEngagements.productKey,'studio'))).for('update');
    if(!engagement)throw new Error('Video agreement unavailable.');
    const jobs=createPostgresJobDelivery(tx,{maxAttempts:3,leaseMs:600000,retryDelayMs:30000});
    const prior=await jobs.findByRequest(prepared.admission);
    const job=await persistStudioVideoPlan(tx,prepared,jobs);
    if(!prior){
      const hold=await createProductContractService(tx).reserveStudioVideoQueueFunding(prepared.plan.contract,prepared.plan.contractId,
        prepared.plan.termsSha256,job.jobId,prepared.pricing.reserved,prepared.plan.policy.rateVersion,prepared.pricing.price);
      if(!hold.created)throw new Error('Video queue funding conflict.');
    }
    return job;
  });
}
export async function loadStudioVideoPlan(database:Database,jobId:string,tenantId:string,projectId:string) {
  const [row]=await database.select({stored:studioVideoPlans,job:sharedJobs}).from(studioVideoPlans)
    .innerJoin(sharedJobs,eq(sharedJobs.id,studioVideoPlans.jobId)).where(and(eq(sharedJobs.id,jobId),eq(sharedJobs.tenantId,tenantId),
      eq(sharedJobs.projectId,projectId),eq(sharedJobs.product,'studio'),eq(sharedJobs.operation,'studio-video-v1')));
  if(!row)return null;
  // Restore immutable history at its persisted admission time. Current
  // license, contract and rights checks remain mandatory before dispatch.
  const result=await prepareStudioVideoPlan(row.stored.plan,row.stored.createdAt);
  if(result.plan.request.scope.tenantId!==tenantId||result.plan.request.scope.projectId!==projectId||row.stored.contractId!==result.plan.contractId||row.stored.planSha256!==result.planSha256||
    row.job.requestSha256!==result.admission.requestSha256||row.job.idempotencyKey!==result.admission.idempotencyKey)throw new Error('Video plan integrity mismatch.');
  return result;
}
