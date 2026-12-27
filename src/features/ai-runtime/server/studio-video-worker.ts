import { z } from 'zod';

import { videoReviewEvidence } from '@/features/product-contracts/server/capability-accounting';
import type { createProductContractService } from '@/features/product-contracts/server/service';
import { studioCapabilityRequestKey, studioGeneratedOutputKey } from '@/features/product-contracts/server/studio-capability-keys';
import type { JobHandler, JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import type { PrivateArtifact } from '@/shared/infrastructure/private-artifacts';
import { assertSourceFidelity } from '@/shared/media/contracts';

import { type StudioVideoPlan } from './studio-video-plan';
import type { loadStudioVideoPlan } from './studio-video-plan-store';

type Prepared=NonNullable<Awaited<ReturnType<typeof loadStudioVideoPlan>>>;
type Ledger=Pick<ReturnType<typeof createProductContractService>,'reserve'|'recordCapabilityReceipt'|'settleRecordedCapability'|'settleUsage'>;
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const evidence=z.strictObject({imageDigest:z.string(),weightsManifestSha256:digest,codeRevision:z.string(),pipelineVersion:z.string(),
  providerRequestId:z.string().min(1).max(200),allocatedSeconds:z.number().int().positive(),durationMs:z.number().int().positive(),
  outputSha256:digest,provenanceRef:z.string().min(1).max(200)});
type RunnerResult={bytes:Uint8Array; evidence:unknown};
type Review={safety:'passed';provenance:'passed';reviewId:string;requestSha256:string;resolution?:'720p'|'1080p';fidelity?:unknown};
type OutputDependencies={
  review(plan:StudioVideoPlan,result:{bytes:Uint8Array;evidence:z.infer<typeof evidence>},signal:AbortSignal,source?:PrivateArtifact):Promise<Review>;
  store(scope:StudioVideoPlan['request']['scope']&{idempotencyKey:string},output:{bytes:Uint8Array;mimeType:string},signal:AbortSignal):Promise<string>;
  ledger:Pick<Ledger,'recordCapabilityReceipt'>;
};
/** Identical output integrity, fidelity and receipt validation on both paths.
 * Recovery may record an existing output, never reserve or start inference. */
export async function recordReviewedStudioVideoOutput(config:OutputDependencies,prepared:Prepared,result:RunnerResult,
  source:PrivateArtifact|undefined,key:string,signal:AbortSignal,verify:()=>Promise<void>){
  const {plan,pricing}=prepared;
  const proof=evidence.parse(result.evidence);
  const actualHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(result.bytes))),b=>b.toString(16).padStart(2,'0')).join('');
  if(result.bytes.length<12||result.bytes.length>24000000||new TextDecoder().decode(result.bytes.slice(4,8))!=='ftyp'||
    proof.outputSha256!==actualHash||proof.imageDigest!==plan.policy.imageDigest||proof.weightsManifestSha256!==plan.policy.weightsManifestSha256||
    proof.codeRevision!==plan.policy.codeRevision||proof.pipelineVersion!==plan.policy.pipelineVersion||
    proof.allocatedSeconds>plan.policy.maxAllocatedSeconds||proof.durationMs>plan.policy.maxDurationMs+50)throw new Error('Video receipt unavailable.');
  await verify();
  const review=await config.review(plan,{bytes:result.bytes,evidence:proof},signal,source);
  if(review.safety!=='passed'||review.provenance!=='passed'||(plan.request.resolution&&review.resolution!==plan.request.resolution))throw new Error('Video review failed.');
  if(plan.request.mode==='video'){
    assertSourceFidelity(plan.request,{artifact:{artifactId:'pending',revisionId:'pending',sha256:actualHash},durationMs:proof.durationMs,
      receipt:{adapterId:plan.policy.routeId,version:plan.policy.pipelineVersion}},review.fidelity,50);
  }else if(Math.abs(proof.durationMs-plan.request.durationMs)>50)throw new Error('Video duration mismatch.');
  const reviewed=videoReviewEvidence.parse({reviewId:review.reviewId,requestSha256:review.requestSha256,outputSha256:actualHash,
    codeRevision:proof.codeRevision,weightsManifestSha256:proof.weightsManifestSha256,provenanceRef:proof.provenanceRef,durationMs:proof.durationMs,
    safety:review.safety,provenance:review.provenance,...(plan.request.resolution?{resolution:review.resolution}:{}),...(plan.request.mode==='video'?{fidelity:review.fidelity}:{})});
  if(reviewed.fidelity&&reviewed.fidelity.reviewId!==reviewed.reviewId)throw new Error('Video review identity mismatch.');
  await verify();
  const artifactId=await config.store({...plan.request.scope,idempotencyKey:studioGeneratedOutputKey(plan.contractId,key)},{bytes:result.bytes,mimeType:'video/mp4'},signal);
  await config.ledger.recordCapabilityReceipt(plan.contract,plan.contractId,key,{routeId:pricing.price.routeId,provider:pricing.price.provider,
    deployment:pricing.price.deployment,version:pricing.price.version,providerRequestId:proof.providerRequestId,videoReview:reviewed,
    usage:{status:'reported',units:[{meter:'allocated-gpu-seconds',quantity:String(proof.allocatedSeconds)},...(pricing.price.arithmetic==='studio-video-output-v1'?[{meter:'output-clip',quantity:'1'}]:[])]}},[artifactId]);
}

/** No registered production handler until license and real runner are
 * accepted. Use existing global GPU slot/lease, but Studio contract funding
 * rather than the Enterprise credit reservation. */
export function createStudioVideoWorker(config:{
  load(jobId:string,tenantId:string,projectId:string):Promise<Prepared|null>;
  authorize(plan:StudioVideoPlan,signal:AbortSignal,phase?:'dispatch'|'continuation'):Promise<void>;
  prepareStorage?(signal:AbortSignal):Promise<void>;
  currentLease(jobId:string,token:string):Promise<boolean>;
  runner:{generate(plan:StudioVideoPlan,source:PrivateArtifact|undefined,attemptKey:string,signal:AbortSignal):Promise<RunnerResult>};
  review(plan:StudioVideoPlan,result:{bytes:Uint8Array;evidence:z.infer<typeof evidence>},signal:AbortSignal,source?:PrivateArtifact):Promise<Review>;
  store(scope:StudioVideoPlan['request']['scope']&{idempotencyKey:string},output:{bytes:Uint8Array;mimeType:string},signal:AbortSignal):Promise<string>;
  ledger:Ledger;
  reserveAttempt?(prepared:Prepared,job:Parameters<JobHandler>[0]):Promise<{created:boolean}>;
}):JobHandlerRegistration {
  const execute:JobHandler=async(job,signal,inputs)=>{
    if(process.env.MKETY_STUDIO_VIDEO_ENABLED!=='true'||job.product!=='studio'||job.operation!=='studio-video-v1')return 'not-dispatched';
    const prepared=await config.load(job.id,job.tenantId,job.projectId);
    if(!prepared||job.requestSha256!==prepared.admission.requestSha256||job.idempotencyKey!==prepared.admission.idempotencyKey||job.tenantId!==prepared.plan.request.scope.tenantId||job.projectId!==prepared.plan.request.scope.projectId)return 'not-dispatched';
    const {plan,pricing}=prepared;
    const source=inputs.get('source');
    if(plan.request.mode==='text'?inputs.size!==0:(!source||inputs.size!==1||source.revision.artifactId!==plan.request.source.artifactId||
      source.revision.revisionId!==plan.request.source.revisionId||source.sha256!==plan.request.source.sha256))return 'not-dispatched';
    if(source&&!(plan.request.mode==='image'?source.contentType==='image/png':plan.request.mode==='audio'?['audio/wav','audio/mpeg','audio/flac'].includes(source.contentType):source.contentType==='video/mp4'))return 'not-dispatched';
    const verify=async(phase:'dispatch'|'continuation'='continuation')=>{signal.throwIfAborted();await config.authorize(plan,signal,phase);if(!await config.currentLease(job.id,job.state.token))throw new Error('Video lease expired.');};
    try{
      await verify();
      // Only one remote readiness probe, before allowance reservation and paid dispatch.
      await config.prepareStorage?.(signal);
    }catch{return 'not-dispatched';}
    const key=studioCapabilityRequestKey(job.projectId,'video:'+job.id+':'+job.state.attempts);
    const hold=config.reserveAttempt?await config.reserveAttempt(prepared,job):
      await config.ledger.reserve(plan.contract,plan.contractId,key,'video-generation',pricing.reserved,new Date(),plan.policy.rateVersion,pricing.price);
    if(!hold.created)return 'unknown';
    let dispatched=false;
    try{
      await verify('dispatch');
      dispatched=true;
      const result=await config.runner.generate(plan,source,key,signal);
      await recordReviewedStudioVideoOutput(config,prepared,result,source,key,signal,()=>verify());
      await config.ledger.settleRecordedCapability(plan.contract,plan.contractId,key);
      // A lost lease must enter reconciliation; never run inference twice.
      await verify();
      return 'completed';
    }catch{
      await config.ledger.settleUsage(plan.contract,plan.contractId,key,{status:dispatched?'unknown':'not-dispatched'});
      return dispatched?'unknown':'not-dispatched';
    }
  };
  return {accelerator:'a100',execute};
}
