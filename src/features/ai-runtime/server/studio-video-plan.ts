import { createHash } from 'node:crypto';
import { z } from 'zod';

import { economicCostEnvelope } from '@/features/product-contracts/server/economic-admission';
import { normalizeCapabilityPrice } from '@/features/product-contracts/server/capability-accounting';
import { type JobInputs, jobInputsDigest } from '@/shared/infrastructure/job-inputs';
import { videoRequestSchema } from '@/shared/media/contracts';

import { studioVideoOutputMinor } from './studio-video-tariff';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const ref = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/);
const rate = z.string().regex(/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,12})?$/).refine(value=>/[1-9]/.test(value));
export const studioVideoPolicy = z.strictObject({
  routeId: z.uuid(), model: z.literal('LTX-2.5'), codeRevision: z.string().regex(/^[a-f0-9]{40}$/),
  imageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/), weightsManifestSha256: digest,
  licenseEvidenceRef: ref, licenseExpiresAt: z.iso.datetime(), approvedBy: ref,
  pipelineVersion: ref, rateVersion: ref, modes: z.array(z.enum(['text','image','audio','video'])).min(1).max(4),
  maxDurationMs: z.number().int().min(1000).max(30000), maxAllocatedSeconds: z.number().int().min(1).max(480),
  minorPerGpuSecond: rate, usdMicrosPerGpuSecond: rate,
  customerPricing: z.literal('output-duration-v1').optional(),
  economicEnvelope: economicCostEnvelope.optional(),
  minReplicas: z.literal(0), maxReplicas: z.literal(1), accelerator: z.literal('a100'),
}).refine(value=>new Set(value.modes).size===value.modes.length);
const contract = z.strictObject({ tenantId:z.uuid(), productKey:z.literal('studio'), engagementId:z.uuid() });
export const studioVideoPlanSchema = z.strictObject({
  contract, contractId:z.uuid(), termsSha256:digest, requestedBy:z.string().min(1).max(255),
  operationKey:z.uuid(), reviewEvidenceRef:ref, request:videoRequestSchema,
  policy:studioVideoPolicy,
});
export type StudioVideoPlan=z.infer<typeof studioVideoPlanSchema>;
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Trusted policy/rights review required before creating a plan. A policy is
 * not proof of actual license clearance; no default policy is provided. */
export async function prepareStudioVideoPlan(raw:unknown,now=new Date()) {
  const plan=studioVideoPlanSchema.parse(raw);
  const {request,policy}=plan;
  const duration=request.mode==='video'?request.sourceDurationMs:request.durationMs;
  if(request.scope.product!=='studio'||request.scope.tenantId!==plan.contract.tenantId||
      !z.uuid().safeParse(request.scope.projectId).success||!policy.modes.includes(request.mode)||
      duration>policy.maxDurationMs||Date.parse(policy.licenseExpiresAt)<=now.getTime())throw new Error('Video policy unavailable.');
  const artifacts:JobInputs['artifacts']=request.mode==='text'?[]:[{role:'source',artifactId:z.uuid().parse(request.source.artifactId),
    revisionId:z.uuid().parse(request.source.revisionId),sha256:request.source.sha256}];
  const inputs:JobInputs={version:1,artifacts};
  const pricing=studioVideoPricing(policy,request.scope.projectId,{durationMs:duration,resolution:request.resolution});
  return {plan,planSha256:hash(plan),inputs,pricing,admission:{scope:request.scope,operation:'studio-video-v1',
    idempotencyKey:'video-'+hash([plan.contractId,plan.requestedBy,plan.operationKey]),requestSha256:await jobInputsDigest(inputs)}};
}

export function studioVideoPricing(policy:z.infer<typeof studioVideoPolicy>,projectId:string,output?:{durationMs:number;resolution?:'720p'|'1080p'}){
  if(policy.customerPricing==='output-duration-v1'){
    if(!output?.resolution||output.durationMs>policy.maxDurationMs)throw new Error('Output pricing unavailable.');
    return normalizeCapabilityPrice({routeId:policy.routeId,provider:'ltx-self-hosted',deployment:policy.imageDigest,
      version:policy.pipelineVersion,projectId,rateVersion:policy.rateVersion,arithmetic:'studio-video-output-v1',
      ...(policy.economicEnvelope?{economicEnvelope:policy.economicEnvelope}:{}),meters:[
        {meter:'allocated-gpu-seconds',maxQuantity:String(policy.maxAllocatedSeconds),minorPerUnit:'0',providerUsdMicrosPerUnit:policy.usdMicrosPerGpuSecond},
        {meter:'output-clip',maxQuantity:'1',minorPerUnit:studioVideoOutputMinor(output.durationMs,output.resolution).toString(),providerUsdMicrosPerUnit:'0'},
      ]});
  }
  if(output?.resolution)throw new Error('Resolution requires an approved output tariff.');
  return normalizeCapabilityPrice({routeId:policy.routeId,provider:'ltx-self-hosted',deployment:policy.imageDigest,
    version:policy.pipelineVersion,projectId:projectId,rateVersion:policy.rateVersion,arithmetic:'decimal-v1',
    meters:[{meter:'allocated-gpu-seconds',maxQuantity:String(policy.maxAllocatedSeconds),minorPerUnit:policy.minorPerGpuSecond,providerUsdMicrosPerUnit:policy.usdMicrosPerGpuSecond}]});
}
