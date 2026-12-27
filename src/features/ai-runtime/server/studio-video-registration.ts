import { and, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { createProductContractService } from '@/features/product-contracts/server/service';
import type { Database } from '@/shared/db';
import { sharedGpuSlots, sharedJobs } from '@/shared/db/schema';

import { createStudioPrivateMedia } from './studio-private-media';
import { createStudioVideoApprovals } from './studio-video-approvals';
import { loadStudioVideoPlan } from './studio-video-plan-store';
import { createStudioVideoTransport } from './studio-video-transport';
import { createStudioVideoWorker } from './studio-video-worker';

const route='studio:studio-video-v1';
const enabled=()=>process.env.MKETY_STUDIO_VIDEO_WORKER_ENABLED==='true'&&process.env.MKETY_STUDIO_VIDEO_ENABLED==='true';
const digest=z.string().regex(/^sha256:[a-f0-9]{64}$/);
const evidenceRef=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/);
/** Check the database clock and exact reserved GPU slot, not a caller clock.
 * A stale lease or wrong slot cannot authorize external work. */
export async function currentStudioVideoLease(database:Pick<Database,'select'>,jobId:string,token:string){
  if(!z.uuid().safeParse(jobId).success||!z.uuid().safeParse(token).success)return false;
  const [row]=await database.select({id:sharedJobs.id}).from(sharedJobs)
    .innerJoin(sharedGpuSlots,and(eq(sharedGpuSlots.jobId,sharedJobs.id),eq(sharedGpuSlots.leaseToken,token),eq(sharedGpuSlots.accelerator,'a100')))
    .where(and(eq(sharedJobs.id,jobId),eq(sharedJobs.product,'studio'),eq(sharedJobs.operation,'studio-video-v1'),
      sql`${sharedJobs.state}->>'status' = 'leased'`,sql`${sharedJobs.state}->>'token' = ${token}`,gt(sharedJobs.leaseUntil,sql`clock_timestamp()`)));
  return Boolean(row);
}
/** Separate deployment opt-in after P6 acceptance. No fallback identities,
 * endpoints or runner. Missing configuration does not register a handler. */
export function createStudioVideoWorkerRegistration(database:Database,fetcher:typeof fetch=fetch){
  if(!enabled())return null;
  const imageDigest=digest.parse(process.env.MKETY_STUDIO_VIDEO_ACCEPTED_IMAGE_DIGEST);
  evidenceRef.parse(process.env.MKETY_STUDIO_VIDEO_RUNTIME_ACCEPTANCE_REF);
  if(!z.uuid().safeParse(process.env.MKETY_STUDIO_STORAGE_CLIENT_ID).success)throw new Error('Dedicated Studio storage identity unavailable.');
  const media=createStudioPrivateMedia(database,fetcher);
  const approvals=createStudioVideoApprovals(database);
  const transport=createStudioVideoTransport({
    launcher:{origin:process.env.MKETY_STUDIO_VIDEO_LAUNCHER_ORIGIN??'',secret:process.env.MKETY_STUDIO_VIDEO_LAUNCHER_SECRET??''},
    reviewer:{origin:process.env.MKETY_STUDIO_VIDEO_REVIEWER_ORIGIN??'',secret:process.env.MKETY_STUDIO_VIDEO_REVIEWER_SECRET??''},
    readSource:(artifact,signal)=>media.content.read(artifact,24000000,signal),fetcher,
  });
  const ledger=createProductContractService(database);
  const registration=createStudioVideoWorker({
    load:(id,tenantId,projectId)=>loadStudioVideoPlan(database,id,tenantId,projectId),
    authorize:async(plan,signal,phase)=>{
      if(!enabled()||plan.policy.imageDigest!==imageDigest)throw new Error('Video worker unavailable.');
      await approvals.authorize(plan,signal,new Date(),phase==='dispatch'?(plan.policy.maxAllocatedSeconds+90)*1000:0);
    },
    prepareStorage:signal=>media.prepare(signal),
    currentLease:(id,token)=>currentStudioVideoLease(database,id,token),
    runner:transport,
    review:(plan,result,signal,source)=>transport.review(plan,result,source,signal),
    store:media.content.store,
    ledger,
    reserveAttempt:(prepared,job)=>ledger.reserveStudioVideoAttempt(prepared.plan.contract,prepared.plan.contractId,prepared.plan.termsSha256,
      {jobId:job.id,projectId:job.projectId,token:job.state.token,attempts:job.state.attempts,planSha256:prepared.planSha256},
      prepared.pricing.reserved,prepared.plan.policy.rateVersion,prepared.pricing.price),
  });
  return [route,registration] as const;
}
