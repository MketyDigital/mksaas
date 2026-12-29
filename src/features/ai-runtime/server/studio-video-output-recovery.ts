import { and, eq, sql } from 'drizzle-orm';

import { createProductContractService } from '@/features/product-contracts/server/service';
import type { Database } from '@/shared/db';
import { sharedJobs, studioMediaJobs } from '@/shared/db/schema';

import { createStudioPrivateMedia } from './studio-private-media';
import { createStudioVideoApprovals } from './studio-video-approvals';
import type { StudioVideoOutputRecovery } from './studio-video-recovery';
import { createStudioVideoTransport } from './studio-video-transport';
import { recordReviewedStudioVideoOutput } from './studio-video-worker';

/** Worker-only lookup/review/storage recovery. No generation, new funding
 * reservation or current-rate substitution. Existing reconciliation finalizes
 * the job only after its locally bound reviewed receipt has been recorded. */
export function configuredStudioVideoOutputRecovery(database:Database):StudioVideoOutputRecovery|undefined{
  if(process.env.MKETY_STUDIO_VIDEO_OUTPUT_RECOVERY_ENABLED!=='true')return undefined;
  const media=createStudioPrivateMedia(database);
  const approvals=createStudioVideoApprovals(database);
  const transport=createStudioVideoTransport({
    launcher:{origin:process.env.MKETY_STUDIO_VIDEO_LAUNCHER_ORIGIN??'',secret:process.env.MKETY_STUDIO_VIDEO_LAUNCHER_SECRET??''},
    reviewer:{origin:process.env.MKETY_STUDIO_VIDEO_REVIEWER_ORIGIN??'',secret:process.env.MKETY_STUDIO_VIDEO_REVIEWER_SECRET??''},
    readSource:(artifact,signal)=>media.content.read(artifact,24000000,signal),
  });
  const ledger=createProductContractService(database);
  return async(prepared,source,key,job,signal)=>{
    const {plan}=prepared;
    const verify=async()=>{
      signal.throwIfAborted();
      await approvals.authorize(plan,signal);
      const [current]=await database.select({id:sharedJobs.id}).from(sharedJobs).where(and(eq(sharedJobs.id,job.id),
        eq(sharedJobs.product,'studio'),eq(sharedJobs.tenantId,plan.request.scope.tenantId),eq(sharedJobs.projectId,plan.request.scope.projectId),
        sql`${sharedJobs.state}->>'status' = 'reconcile'`,sql`${sharedJobs.state}->>'token' = ${job.state.token}`));
      const [control]=await database.select({cancelled:studioMediaJobs.cancelRequestedAt}).from(studioMediaJobs).where(eq(studioMediaJobs.jobId,job.id)).limit(1);
      if(!current||control?.cancelled)throw new Error('Video output recovery unavailable.');
    };
    await verify();
    const result=await transport.retrieveCompleted(plan,source,key,signal);
    if(!result)return false;
    await media.prepare(signal);
    await recordReviewedStudioVideoOutput({ledger,store:media.content.store,review:(plan,result,signal,source)=>transport.review(plan,result,source,signal)},
      prepared,result,source,key,signal,verify);
    return true;
  };
}
