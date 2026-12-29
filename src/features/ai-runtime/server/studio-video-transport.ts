import { z } from 'zod';
import { createHash } from 'node:crypto';

import { MAX_PRIVATE_MEDIA_BYTES } from '@/shared/infrastructure/private-artifact-content';
import { type PrivateArtifact, verifyArtifactBytes } from '@/shared/infrastructure/private-artifacts';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { assertPublicHttpsUrl } from '@/shared/security/outbound-url';

import type { StudioVideoPlan } from './studio-video-plan';

const digest=z.string().regex(/^[a-f0-9]{64}$/);
const attempt=z.string().regex(/^capability:[a-f0-9]{64}$/);
const accepted=z.strictObject({attemptKey:attempt,requestSha256:digest,status:z.enum(['accepted','running','completed'])});
export const studioVideoExecutionEvidence=z.strictObject({imageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/),weightsManifestSha256:digest,
  codeRevision:z.string().regex(/^[a-f0-9]{40}$/),pipelineVersion:z.string().min(1).max(160),providerRequestId:z.string().min(1).max(200),
  allocatedSeconds:z.number().int().positive().max(480),durationMs:z.number().int().positive().max(30050),
  outputSha256:digest,provenanceRef:z.string().min(1).max(200)});
const terminalEvidence=z.strictObject({providerRequestId:z.string().regex(/^\/subscriptions\/[a-fA-F0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]{1,90}\/providers\/Microsoft\.App\/jobs\/[a-z0-9-]{1,32}\/executions\/[a-z0-9-]{1,80}$/),
  imageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/),allocatedSeconds:z.number().int().min(1).max(86400),
  allocationTerminated:z.literal(true),outcome:z.literal('no-delivery'),provenanceRef:z.string().regex(/^signed-(?:terminal|allocation):[a-f0-9]{64}$/)});
export type StudioVideoTerminalEvidence=z.infer<typeof terminalEvidence>;
const status=z.discriminatedUnion('status',[
  z.strictObject({attemptKey:attempt,requestSha256:digest,status:z.enum(['accepted','running','failed','unknown','not-dispatched'])}),
  z.strictObject({attemptKey:attempt,requestSha256:digest,status:z.literal('completed'),evidence:studioVideoExecutionEvidence}),
  z.strictObject({attemptKey:attempt,requestSha256:digest,status:z.literal('terminated'),evidence:terminalEvidence}),
]);
const reviewResponse=z.strictObject({requestSha256:digest,outputSha256:digest,reviewId:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/),
  safety:z.literal('passed'),provenance:z.literal('passed'),resolution:z.enum(['720p','1080p']).optional(),fidelity:z.unknown().optional()});
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const unavailable=()=>new Error('Video transport unavailable; reconcile the existing attempt.');
type Endpoint={origin:string;secret:string};
type ReadSource=(artifact:PrivateArtifact,signal:AbortSignal)=>Promise<ArrayBuffer>;
function endpoint(raw:Endpoint){
  const url=assertPublicHttpsUrl(raw.origin,{allowedSuffixes:['.azurecontainerapps.io']});
  if(url.pathname!=='/'||url.search||url.hash||!(/^[A-Za-z0-9_-]{32,256}$/.test(raw.secret)))throw unavailable();
  return {origin:url.origin,secret:raw.secret};
}
function wait(ms:number,signal:AbortSignal){
  return new Promise<void>((resolve,reject)=>{
    if(signal.aborted){reject(unavailable());return;}
    const stop=()=>{clearTimeout(timer);reject(unavailable());};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);
    signal.addEventListener('abort',stop,{once:true});
  });
}
async function json(response:Response,signal:AbortSignal){
  if(!response.body||response.headers.get('content-type')?.split(';')[0]!=='application/json')throw unavailable();
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readPrivateObject(response.body,undefined,64000,signal)));
}
function packet(plan:StudioVideoPlan){
  return {model:plan.policy.model,codeRevision:plan.policy.codeRevision,weightsManifestSha256:plan.policy.weightsManifestSha256,
    imageDigest:plan.policy.imageDigest,pipelineVersion:plan.policy.pipelineVersion,mode:plan.request.mode,prompt:plan.request.prompt,
    durationMs:plan.request.mode==='video'?plan.request.sourceDurationMs:plan.request.durationMs,aspectRatio:plan.request.aspectRatio,
    maxAllocatedSeconds:plan.policy.maxAllocatedSeconds,...(plan.request.resolution?{resolution:plan.request.resolution}:{})};
}
function exactSource(plan:StudioVideoPlan,source:PrivateArtifact|undefined){
  if(plan.request.mode==='text'){if(source)throw unavailable();return null;}
  if(!source||source.revision.product!=='studio'||source.revision.tenantId!==plan.request.scope.tenantId||
    source.revision.projectId!==plan.request.scope.projectId||source.revision.artifactId!==plan.request.source.artifactId||
    source.revision.revisionId!==plan.request.source.revisionId||source.sha256!==plan.request.source.sha256||
    source.byteLength<1||source.byteLength>MAX_PRIVATE_MEDIA_BYTES)throw unavailable();
  return {sha256:source.sha256,contentType:source.contentType};
}
export type StudioVideoNonDispatchLookup = (plan:StudioVideoPlan,source:PrivateArtifact|undefined,
  key:string,signal:AbortSignal)=>Promise<{attemptKey:string;requestSha256:string;terminal?:StudioVideoTerminalEvidence}|null>;

/** Read-only trusted launcher evidence. A missing/failed/unknown attempt or
 * even a terminal ARM status is not a non-dispatch receipt. */
export function createStudioVideoNonDispatchLookup(config:{launcher:Endpoint;fetcher?:typeof fetch;allowTerminal?:boolean}):StudioVideoNonDispatchLookup {
  const launcher=endpoint(config.launcher);
  return async (plan,source,key,signal)=>{
    attempt.parse(key);
    const requestSha256=sha(JSON.stringify({...packet(plan),attemptKey:key,source:exactSource(plan,source)}));
    const response=await (config.fetcher??fetch)(launcher.origin+'/v1/attempts/'+encodeURIComponent(key),{
      method:'GET',redirect:'error',credentials:'omit',cache:'no-store',signal,
      headers:{Authorization:'Bearer '+launcher.secret},
    });
    if(response.status!==200){await response.body?.cancel().catch(()=>{});return null;}
    const result=status.parse(await json(response,signal));
    signal.throwIfAborted();
    if(result.attemptKey!==key||result.requestSha256!==requestSha256)return null;
    if(result.status==='not-dispatched')return {attemptKey:key,requestSha256};
    if(config.allowTerminal&&result.status==='terminated'&&result.evidence.imageDigest===plan.policy.imageDigest)
      return {attemptKey:key,requestSha256,terminal:result.evidence};
    return null;
  };
}

export function configuredStudioVideoNonDispatchLookup(){
  if(process.env.MKETY_STUDIO_VIDEO_NON_DISPATCH_RECOVERY_ENABLED!=='true')return undefined;
  if(!/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(process.env.MKETY_STUDIO_VIDEO_RUNTIME_ACCEPTANCE_REF??''))throw unavailable();
  return createStudioVideoNonDispatchLookup({launcher:{origin:process.env.MKETY_STUDIO_VIDEO_LAUNCHER_ORIGIN??'',
    secret:process.env.MKETY_STUDIO_VIDEO_LAUNCHER_SECRET??''},
    allowTerminal:process.env.MKETY_STUDIO_VIDEO_TERMINAL_RECOVERY_ENABLED==='true'});
}

/** Trusted first-party launcher protocol. Submit once, poll the exact attempt,
 * never follow caller/provider URLs or automatically retry a paid dispatch.
 * A missing terminal receipt is uncertain, not a failure or zero charge. */
export function createStudioVideoTransport(config:{
  launcher:Endpoint;reviewer:Endpoint;readSource:ReadSource;fetcher?:typeof fetch;
  pollMs?:number;waitFor?:(ms:number,signal:AbortSignal)=>Promise<void>;
}){
  const launcher=endpoint(config.launcher),reviewer=endpoint(config.reviewer);
  if(launcher.origin===reviewer.origin||launcher.secret===reviewer.secret)throw unavailable();
  const fetcher=config.fetcher??fetch;
  const pollMs=config.pollMs??3000;
  if(!Number.isInteger(pollMs)||pollMs<1000||pollMs>10000)throw unavailable();
  const waitFor=config.waitFor??wait;
  const call=(service:Endpoint,path:string,init:RequestInit,signal:AbortSignal)=>{
    signal.throwIfAborted();
    return fetcher(service.origin+path,{...init,redirect:'error',credentials:'omit',cache:'no-store',signal,
      headers:{Authorization:'Bearer '+service.secret,...init.headers}});
  };
  const appendSource=async(form:FormData,source:PrivateArtifact|undefined,signal:AbortSignal)=>{
    if(source){
      const bytes=await config.readSource(source,signal);
      await verifyArtifactBytes(source,bytes);
      form.append('source',new Blob([bytes],{type:'application/octet-stream'}),'source');
    }
  };
  async function completedOutput(plan:StudioVideoPlan,path:string,evidence:z.infer<typeof studioVideoExecutionEvidence>,signal:AbortSignal){
    if(evidence.imageDigest!==plan.policy.imageDigest||evidence.codeRevision!==plan.policy.codeRevision||
      evidence.weightsManifestSha256!==plan.policy.weightsManifestSha256||evidence.pipelineVersion!==plan.policy.pipelineVersion||
      evidence.allocatedSeconds>plan.policy.maxAllocatedSeconds)throw unavailable();
    const output=await call(launcher,path+'/output',{method:'GET'},signal);
    if(output.status!==200||!output.body||output.headers.get('content-type')!=='video/mp4')throw unavailable();
    const bytes=await readPrivateObject(output.body,undefined,MAX_PRIVATE_MEDIA_BYTES,signal);
    if(bytes.byteLength<12||new TextDecoder().decode(bytes.slice(4,8))!=='ftyp')throw unavailable();
    await verifyArtifactBytes({byteLength:bytes.byteLength,sha256:evidence.outputSha256},bytes);
    return {bytes:new Uint8Array(bytes),evidence};
  }
  return {
    async retrieveCompleted(plan:StudioVideoPlan,source:PrivateArtifact|undefined,key:string,signal:AbortSignal){
      attempt.parse(key);
      const expected=sha(JSON.stringify({...packet(plan),attemptKey:key,source:exactSource(plan,source)}));
      const path='/v1/attempts/'+encodeURIComponent(key);
      const response=await call(launcher,path,{method:'GET'},signal);
      if(response.status!==200){await response.body?.cancel().catch(()=>{});return null;}
      const result=status.parse(await json(response,signal));
      if(result.status!=='completed'||result.attemptKey!==key||result.requestSha256!==expected)return null;
      return completedOutput(plan,path,result.evidence,signal);
    },
    async generate(plan:StudioVideoPlan,source:PrivateArtifact|undefined,key:string,signal:AbortSignal){
      attempt.parse(key);
      const deadline=AbortSignal.any([signal,AbortSignal.timeout((plan.policy.maxAllocatedSeconds+30)*1000)]);
      const sourceIdentity=exactSource(plan,source);
      const payload=JSON.stringify({...packet(plan),attemptKey:key,source:sourceIdentity});
      const requestSha256=sha(payload);
      const form=new FormData();
      form.append('request',new Blob([payload],{type:'application/json'}),'request.json');
      await appendSource(form,source,deadline);
      const path='/v1/attempts/'+encodeURIComponent(key);
      try {
        const submitted=await call(launcher,'/v1/attempts',{method:'POST',headers:{'x-mkety-request-sha256':requestSha256},body:form},deadline);
        if(submitted.status!==202)throw unavailable();
        const ack=accepted.parse(await json(submitted,deadline));
        const matches=(value:{attemptKey:string;requestSha256:string})=>value.attemptKey===key&&value.requestSha256===requestSha256;
        if(!matches(ack))throw unavailable();
        const maxPolls=Math.ceil((plan.policy.maxAllocatedSeconds+30)*1000/pollMs);
        for(let i=0;i<maxPolls;i++){
          await waitFor(pollMs,deadline);
          const response=await call(launcher,path,{method:'GET'},deadline);
          if(response.status!==200)throw unavailable();
          const result=status.parse(await json(response,deadline));
          if(!matches(result))throw unavailable();
          if(result.status==='failed'||result.status==='unknown'||result.status==='not-dispatched'||result.status==='terminated')throw unavailable();
          if(result.status==='completed'){
            return await completedOutput(plan,path,result.evidence,deadline);
          }
        }
        throw unavailable();
      } finally {
        // This is a durable cancellation request, not proof of deallocation.
        // Use a separate short deadline because the worker signal is already aborted.
        if (deadline.aborted) {
          try {
            const response=await call(launcher,path+'/cancel',{method:'POST',
              headers:{'x-mkety-request-sha256':requestSha256}},AbortSignal.timeout(5000));
            await response.body?.cancel().catch(()=>{});
          } catch { /* Reconcile the existing attempt; never start another. */ }
        }
      }
    },
    async review(plan:StudioVideoPlan,result:{bytes:Uint8Array;evidence:unknown},source:PrivateArtifact|undefined,signal:AbortSignal){
      const evidence=studioVideoExecutionEvidence.parse(result.evidence);
      const sourceIdentity=exactSource(plan,source);
      const bytes=new Uint8Array(result.bytes);
      if(bytes.byteLength<12||bytes.byteLength>MAX_PRIVATE_MEDIA_BYTES)throw unavailable();
      await verifyArtifactBytes({sha256:evidence.outputSha256,byteLength:bytes.byteLength},bytes.buffer);
      const deadline=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
      const payload=JSON.stringify({...packet(plan),source:sourceIdentity,evidence});
      const requestSha256=sha(payload);
      const form=new FormData();
      form.append('review',new Blob([payload],{type:'application/json'}),'review.json');
      form.append('output',new Blob([bytes],{type:'video/mp4'}),'output.mp4');
      await appendSource(form,source,deadline);
      const response=await call(reviewer,'/v1/reviews',{method:'POST',headers:{'x-mkety-request-sha256':requestSha256},body:form},deadline);
      if(response.status!==200)throw unavailable();
      const resultReview=reviewResponse.parse(await json(response,deadline));
      if(resultReview.requestSha256!==requestSha256||resultReview.outputSha256!==evidence.outputSha256||
        (plan.request.mode==='video'&&!resultReview.fidelity))throw unavailable();
      return {safety:resultReview.safety,provenance:resultReview.provenance,reviewId:resultReview.reviewId,requestSha256,...(resultReview.resolution?{resolution:resultReview.resolution}:{}),fidelity:resultReview.fidelity};
    },
  };
}
