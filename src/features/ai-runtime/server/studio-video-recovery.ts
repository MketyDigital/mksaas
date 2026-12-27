import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';

import { calculateCapabilityCharge, normalizeCapabilityPrice, normalizeCapabilityReceipt } from '@/features/product-contracts/server/capability-accounting';
import { createProductContractService } from '@/features/product-contracts/server/service';
import { studioCapabilityRequestKey, studioGeneratedOutputKey } from '@/features/product-contracts/server/studio-capability-keys';
import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContracts, productContractUsage, productEngagements, sharedJobs, studioMediaJobs, studioVideoPlans } from '@/shared/db/schema';
import { jobInputsDigest, jobInputsSchema } from '@/shared/infrastructure/job-inputs';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import type { PrivateArtifact } from '@/shared/infrastructure/private-artifacts';

import { prepareStudioVideoPlan } from './studio-video-plan';
import type { StudioVideoNonDispatchLookup } from './studio-video-transport';

/** Sweep terminal failures and, after the version gate, pre-dispatch reconciliations
 * with a still-unpromoted queue hold. The service rechecks locks and attempt history. */
export async function releaseFailedStudioVideoQueueFunding(database:Database,batchSize=20){
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>100)throw new Error('Invalid Studio recovery batch.');
  const rows=await database.select({jobId:sharedJobs.id,contractId:productContracts.id,tenantId:sharedJobs.tenantId,
    engagementId:productEngagements.id,usageId:productContractUsage.id})
    .from(studioVideoPlans).innerJoin(sharedJobs,eq(sharedJobs.id,studioVideoPlans.jobId))
    .innerJoin(productContracts,eq(productContracts.id,studioVideoPlans.contractId))
    .innerJoin(productEngagements,and(eq(productEngagements.id,productContracts.engagementId),eq(productEngagements.tenantId,sharedJobs.tenantId)))
    .innerJoin(productContractUsage,and(eq(productContractUsage.contractId,productContracts.id),
      sql`${productContractUsage.requestKey} = 'video-queue:' || ${sharedJobs.id}::text`))
    .where(and(eq(sharedJobs.product,'studio'),eq(sharedJobs.operation,'studio-video-v1'),eq(productEngagements.productKey,'studio'),
      (process.env.MKETY_STUDIO_VIDEO_QUEUE_RECOVERY_ENABLED==='true'
        ? sql`${sharedJobs.state}->>'status' IN ('failed','reconcile')`
        : sql`${sharedJobs.state}->>'status' = 'failed'`),eq(productContractUsage.capability,'video-generation'),
      eq(productContractUsage.status,'held'),isNull(productContractUsage.providerReceipt)))
    .orderBy(sql`${productContractUsage.recoveryAttemptedAt} NULLS FIRST`,sharedJobs.id).limit(batchSize);
  const ledger=createProductContractService(database);
  let released=0;
  for(const row of rows){
    await database.update(productContractUsage).set({recoveryAttemptedAt:new Date()}).where(eq(productContractUsage.id,row.usageId));
    try {
      if(await ledger.releaseStudioVideoQueueFunding({productKey:'studio',tenantId:row.tenantId,engagementId:row.engagementId},row.contractId,row.jobId))released++;
    } catch { /* Keep the exact hold intact and continue other recovery rows. */ }
  }
  return released;
}

/** Bounded lookup of an exact promoted hold with no provider receipt. Never
 * starts/stops inference, and never treats a missing remote row as evidence. */
export type StudioVideoOutputRecovery=(prepared:Awaited<ReturnType<typeof prepareStudioVideoPlan>>,source:PrivateArtifact|undefined,
  key:string,job:{id:string;state:{status:'reconcile';attempts:number;token?:string}},signal:AbortSignal)=>Promise<boolean>;
export async function recoverStudioVideoNonDispatch(database:Database,lookup:StudioVideoNonDispatchLookup,batchSize=5,
  recoverOutput?:StudioVideoOutputRecovery){
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>20)throw new Error('Invalid Studio lookup batch.');
  const attemptKey=sql<string>`'capability:' || encode(sha256(convert_to(concat('["', ${sharedJobs.projectId}, '","video:', ${sharedJobs.id}, ':', ${sharedJobs.state}->>'attempts', '"]'), 'UTF8')), 'hex')`;
  const rows=await database.select({job:sharedJobs,stored:studioVideoPlans,usage:productContractUsage,
    agreement:productContracts,engagement:productEngagements})
    .from(studioVideoPlans).innerJoin(sharedJobs,eq(sharedJobs.id,studioVideoPlans.jobId))
    .innerJoin(productContracts,eq(productContracts.id,studioVideoPlans.contractId))
    .innerJoin(productEngagements,and(eq(productEngagements.id,productContracts.engagementId),eq(productEngagements.tenantId,sharedJobs.tenantId)))
    .innerJoin(productContractUsage,and(eq(productContractUsage.contractId,productContracts.id),eq(productContractUsage.requestKey,attemptKey)))
    .where(and(eq(sharedJobs.product,'studio'),eq(sharedJobs.operation,'studio-video-v1'),eq(productEngagements.productKey,'studio'),
      sql`${sharedJobs.state}->>'status' = 'reconcile'`,eq(productContractUsage.capability,'video-generation'),
      eq(productContractUsage.status,'held'),isNull(productContractUsage.providerReceipt),isNotNull(productContractUsage.pricingSnapshot)))
    .orderBy(sql`${productContractUsage.recoveryAttemptedAt} NULLS FIRST`,sharedJobs.id).limit(batchSize);
  const deadline=AbortSignal.timeout(recoverOutput?65_000:15_000);
  const ledger=createProductContractService(database);
  let videoNonDispatchReleased=0,videoOutputRecovered=0;
  for(const {job,stored,usage,agreement,engagement} of rows){
    if(deadline.aborted)break;
    await database.update(productContractUsage).set({recoveryAttemptedAt:new Date()}).where(eq(productContractUsage.id,usage.id));
    try{
      if(job.state.status!=='reconcile'||!job.state.token)continue;
      const prepared=await prepareStudioVideoPlan(stored.plan,stored.createdAt);
      const {plan,pricing}=prepared;
      const key=studioCapabilityRequestKey(job.projectId,'video:'+job.id+':'+job.state.attempts);
      if(stored.planSha256!==prepared.planSha256||job.idempotencyKey!==prepared.admission.idempotencyKey||
        job.requestSha256!==prepared.admission.requestSha256||!job.inputs||await jobInputsDigest(jobInputsSchema.parse(job.inputs))!==job.requestSha256||
        plan.request.scope.tenantId!==job.tenantId||plan.request.scope.projectId!==job.projectId||plan.contractId!==agreement.id||
        plan.contract.engagementId!==engagement.id||plan.termsSha256!==agreement.termsSha256||usage.requestKey!==key||
        JSON.stringify(normalizeCapabilityPrice(usage.pricingSnapshot).price)!==JSON.stringify(pricing.price))continue;
      let source:PrivateArtifact|undefined;
      if(plan.request.mode!=='text'){
        const ref=plan.request.source;
        const [row]=await database.select().from(privateArtifactRevisions).where(and(
          eq(privateArtifactRevisions.artifactId,ref.artifactId),eq(privateArtifactRevisions.revisionId,ref.revisionId),
          eq(privateArtifactRevisions.sha256,ref.sha256),eq(privateArtifactRevisions.product,'studio'),
          eq(privateArtifactRevisions.tenantId,job.tenantId),eq(privateArtifactRevisions.projectId,job.projectId)));
        if(!row)continue;
        source={revision:{product:'studio',tenantId:row.tenantId,projectId:row.projectId,artifactId:row.artifactId,revisionId:row.revisionId},
          storage:row.storage,sha256:row.sha256,byteLength:row.byteLength,contentType:row.contentType};
      }
      const proof=await lookup(plan,source,key,deadline);
      if(!proof){
        if(recoverOutput&&!deadline.aborted&&await recoverOutput(prepared,source,key,{id:job.id,state:job.state},deadline))videoOutputRecovered++;
        continue;
      }
      if(proof.attemptKey!==key||deadline.aborted)continue;
      if(await ledger.releaseStudioVideoNonDispatch(plan.contract,agreement.id,{jobId:job.id,token:job.state.token,
        attempts:job.state.attempts,planSha256:prepared.planSha256,...proof,pricingSnapshot:pricing.price}))videoNonDispatchReleased++;
    }catch{/* Keep unknown work and its capacity reserved. */}
  }
  return {videoNonDispatchReleased,...(recoverOutput?{videoOutputRecovered}:{})};
}

/** A reported, locally bound output receipt is written only after the runner
 * returned and independent review passed. Expiry or missing evidence alone
 * cannot prove non-dispatch. Never call a provider or retry generation here. */
export async function recoverStudioVideoJobs(database:Database,batchSize=20){
  if(!Number.isInteger(batchSize)||batchSize<1||batchSize>100)throw new Error('Invalid Studio recovery batch.');
  await releaseFailedStudioVideoQueueFunding(database,batchSize);
  // PostgreSQL SHA256 over exactly the same JSON string as studioCapabilityRequestKey.
  // UUIDs and integer attempt numbers cannot introduce JSON escaping.
  const attemptKey=sql<string>`'capability:' || encode(sha256(convert_to(concat('["', ${sharedJobs.projectId}, '","video:', ${sharedJobs.id}, ':', ${sharedJobs.state}->>'attempts', '"]'), 'UTF8')), 'hex')`;
  const rows=await database.select({job:sharedJobs,stored:studioVideoPlans,usage:productContractUsage,agreement:productContracts,engagement:productEngagements})
    .from(studioVideoPlans).innerJoin(sharedJobs,eq(sharedJobs.id,studioVideoPlans.jobId))
    .innerJoin(productContracts,eq(productContracts.id,studioVideoPlans.contractId))
    .innerJoin(productEngagements,and(eq(productEngagements.id,productContracts.engagementId),eq(productEngagements.tenantId,sharedJobs.tenantId)))
    .innerJoin(productContractUsage,and(eq(productContractUsage.contractId,productContracts.id),eq(productContractUsage.requestKey,attemptKey)))
    .where(and(eq(sharedJobs.product,'studio'),eq(sharedJobs.operation,'studio-video-v1'),eq(productEngagements.productKey,'studio'),
      sql`${sharedJobs.state}->>'status' = 'reconcile'`,eq(productContractUsage.capability,'video-generation'),
      sql`${productContractUsage.status} IN ('held','settled')`,isNotNull(productContractUsage.providerReceipt),isNotNull(productContractUsage.pricingSnapshot)))
    .orderBy(sql`${productContractUsage.recoveryAttemptedAt} NULLS FIRST`,sharedJobs.id).limit(batchSize);
  const ledger=createProductContractService(database);
  const jobs=createPostgresJobDelivery(database,{maxAttempts:3,leaseMs:600000,retryDelayMs:30000});
  let videoFinalized=0,videoHeld=0;
  for(const {job,stored,usage,agreement,engagement} of rows){
    // Cancellation requires provider-stop evidence before any terminal
    // finalization or GPU release. Retain the hold for operator reconciliation.
    const [control] = await database.select({ cancelled: studioMediaJobs.cancelRequestedAt }).from(studioMediaJobs)
      .where(eq(studioMediaJobs.jobId, job.id)).limit(1);
    if (control?.cancelled) { videoHeld++; continue; }
    await database.update(productContractUsage).set({recoveryAttemptedAt:new Date()}).where(eq(productContractUsage.id,usage.id));
    try{
      if(job.state.status!=='reconcile'||!job.state.token)throw new Error('No matching lease.');
      const prepared=await prepareStudioVideoPlan(stored.plan,stored.createdAt);
      const {plan,pricing}=prepared;
      const key=studioCapabilityRequestKey(job.projectId,'video:'+job.id+':'+job.state.attempts);
      if(stored.planSha256!==prepared.planSha256||job.idempotencyKey!==prepared.admission.idempotencyKey||
        job.requestSha256!==prepared.admission.requestSha256||!job.inputs||await jobInputsDigest(jobInputsSchema.parse(job.inputs))!==job.requestSha256||
        plan.request.scope.product!=='studio'||plan.request.scope.tenantId!==job.tenantId||plan.request.scope.projectId!==job.projectId||
        plan.contractId!==agreement.id||plan.contract.engagementId!==engagement.id||plan.termsSha256!==agreement.termsSha256||
        usage.requestKey!==key||JSON.stringify(normalizeCapabilityPrice(usage.pricingSnapshot).price)!==JSON.stringify(pricing.price))throw new Error('Video receipt identity mismatch.');
      const receipt=normalizeCapabilityReceipt(usage.providerReceipt);
      const measured=calculateCapabilityCharge(pricing.price,receipt);
      const output=receipt.outputArtifact;
      const review=receipt.videoReview;
      const duration=plan.request.mode==='video'?plan.request.sourceDurationMs:plan.request.durationMs;
      if(!review||(plan.request.resolution&&review.resolution!==plan.request.resolution)||review.outputSha256!==output?.sha256||review.codeRevision!==plan.policy.codeRevision||review.weightsManifestSha256!==plan.policy.weightsManifestSha256||Math.abs(review.durationMs-duration)>50||
        (plan.request.mode==='video'?(!review.fidelity||review.fidelity.sourceSha256!==plan.request.source.sha256||review.fidelity.outputSha256!==review.outputSha256||review.fidelity.reviewId!==review.reviewId||review.fidelity.outputDurationMs!==review.durationMs):Boolean(review.fidelity)))throw new Error('Video review evidence mismatch.');
      if(!receipt.providerRequestId||!output||output.contentType!=='video/mp4'||measured.reserved!==usage.reservedMinor||
        measured.providerReserved!==usage.reservedProviderCostUsdMicros||measured.actual<=0n||measured.providerActual===null||measured.providerActual<=0n)throw new Error('Incomplete video receipt.');
      const [artifact]=await database.select().from(privateArtifactRevisions).where(and(eq(privateArtifactRevisions.artifactId,output.artifactId),
        eq(privateArtifactRevisions.tenantId,job.tenantId),eq(privateArtifactRevisions.projectId,job.projectId),eq(privateArtifactRevisions.product,'studio'),
        eq(privateArtifactRevisions.idempotencyKey,studioGeneratedOutputKey(agreement.id,key)),isNotNull(privateArtifactRevisions.readyAt),isNull(privateArtifactRevisions.retiredAt)));
      if(!artifact||artifact.revisionId!==output.revisionId||artifact.sha256!==output.sha256||artifact.byteLength!==output.byteLength||artifact.contentType!==output.contentType)throw new Error('Video output evidence unavailable.');
      await ledger.settleRecordedCapability(plan.contract,agreement.id,key);
      const finalized=await jobs.finalizeReconciledJob({product:'studio',tenantId:job.tenantId,projectId:job.projectId},job.id,job.state.token,'completed');
      if(finalized)videoFinalized++;
    }catch{videoHeld++;}
  }
  return {videoFinalized,videoHeld};
}
