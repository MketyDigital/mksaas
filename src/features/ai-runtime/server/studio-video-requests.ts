import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { studioEconomicQuoteEligible } from '@/features/product-contracts/server/economic-admission';
import { createProductContractService } from '@/features/product-contracts/server/service';
import { productTerms, studioContractRole } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { externalIdentities, privateArtifactRevisions, productContracts, productEngagements, projects, sharedJobs, studioArtifactRights, studioVideoApprovals, studioVideoRequests, tenantMemberships } from '@/shared/db/schema';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import { videoRequestSchema } from '@/shared/media/contracts';

import { supportedStudioVideoDuration } from './studio-video-duration';
import { createStudioVideoApprovals } from './studio-video-approvals';
import { prepareStudioVideoPlan, studioVideoPolicy, studioVideoPricing } from './studio-video-plan';
import { persistStudioVideoPlan } from './studio-video-plan-store';

const id=z.uuid();
const base={contractId:id,projectId:id,operationKey:id,prompt:z.string().trim().min(1).max(4000),aspectRatio:z.enum(['16:9','9:16','1:1']),resolution:z.enum(['720p','1080p']).optional(),durationMs:z.number().int().min(1000).max(30000)};
export const videoSubmission=z.discriminatedUnion('mode',[
  z.strictObject({...base,mode:z.literal('text')}),
  z.strictObject({...base,mode:z.literal('image'),artifactId:id}),
  z.strictObject({...base,mode:z.literal('audio'),artifactId:id}),
  z.strictObject({...base,mode:z.literal('video'),artifactId:id}),
]);
const reviewSchema=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('reject'),id,evidenceRef:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/)}),
  z.strictObject({action:z.literal('queue'),id,approvalId:id,evidenceRef:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/)}),
]);
type ReadDb=Pick<Database,'select'>;
const unavailable=()=>new Error('Video request unavailable.');
async function eligible(database:ReadDb,contractId:string,userId:string,now:Date){
  const rows=await database.select({contract:productContracts,engagement:productEngagements,subject:externalIdentities.subject})
    .from(productContracts).innerJoin(productEngagements,eq(productEngagements.id,productContracts.engagementId))
    .innerJoin(tenantMemberships,and(eq(tenantMemberships.tenantId,productEngagements.tenantId),eq(tenantMemberships.userId,userId)))
    .innerJoin(externalIdentities,and(eq(externalIdentities.userId,userId),eq(externalIdentities.provider,'zitadel')))
    .where(and(eq(productContracts.id,contractId),eq(productEngagements.productKey,'studio'))).limit(2);
  const row=rows[0];
  if(rows.length!==1||!row||row.contract.status!=='active'||!row.contract.acceptedAt||!row.contract.provisionedAt||row.contract.startsAt>now||row.contract.endsAt<=now)throw unavailable();
  const terms=productTerms.parse(row.contract.terms);
  if(!studioContractRole(terms,row.subject)||!terms.capabilities.includes('video-generation')||(terms.studioTrial&&process.env.MKETY_STUDIO_TRIALS_ENABLED!=='true'))throw unavailable();
  return {...row,terms};
}
export function createStudioVideoRequests(database:Database){
  return {
    async estimate(raw:unknown,userId:string,now=new Date()){
      const input=z.strictObject({contractId:id,projectId:id,mode:z.enum(['text','image','audio','video']),resolution:z.enum(['720p','1080p']).optional(),durationMs:z.number().int().min(1000).max(30000)}).parse(raw);
      const {contract,engagement,terms}=await eligible(database,input.contractId,userId,now);
      if(!supportedStudioVideoDuration(input.durationMs))return null;
      if(!terms.studioProjectIds?.includes(input.projectId)||(terms.studioTrial&&(!terms.studioTrial.modes.includes(input.mode)||input.durationMs>terms.studioTrial.maxDurationMs)))throw unavailable();
      const [project]=await database.select({id:projects.id}).from(projects).where(and(eq(projects.id,input.projectId),eq(projects.tenantId,engagement.tenantId)));
      if(!project)throw unavailable();
      const rows=await database.select({policy:studioVideoApprovals.policy}).from(studioVideoApprovals)
        .where(and(eq(studioVideoApprovals.contractId,contract.id),eq(studioVideoApprovals.projectId,input.projectId),
          eq(studioVideoApprovals.termsSha256,contract.termsSha256),eq(studioVideoApprovals.enabled,true))).limit(101);
      if(rows.length>100)throw unavailable();
      const caps=rows.flatMap(row=>{
        const policy=studioVideoPolicy.safeParse(row.policy);
        if(!policy.success||policy.data.rateVersion!==terms.rateVersion||Date.parse(policy.data.licenseExpiresAt)<=now.getTime()||
          !policy.data.modes.includes(input.mode)||policy.data.maxDurationMs<input.durationMs||Boolean(policy.data.customerPricing)!==Boolean(input.resolution))return [];
        const quote=studioVideoPricing(policy.data,input.projectId,input);
        if(!studioEconomicQuoteEligible({currency:terms.currency,trial:Boolean(terms.studioTrial),paymentPercent:terms.studioPromotionPercent??100,capability:'video-generation',quote,requireFullCost:process.env.MKETY_STUDIO_FULL_COST_REQUIRED==='true'}))return [];
        return [quote.reserved];
      });
      if(!caps.length)return null;
      // Quote only customer minor units, not the GPU supplier's rate or route.
      return {currency:terms.currency,maxReservedMinor:caps.reduce((a,b)=>a>b?a:b).toString(),rateVersion:terms.rateVersion};
    },
    async submit(raw:unknown,userId:string,now=new Date()){
      const input=videoSubmission.parse(raw);
      if(!supportedStudioVideoDuration(input.durationMs))throw unavailable();
      return database.transaction(async tx=>{
        // Serialize all requests for this agreement, not all tenants.
        const [locked]=await tx.select({id:productContracts.id}).from(productContracts).where(eq(productContracts.id,input.contractId)).for('update');
        if(!locked)throw unavailable();
        const {contract,engagement,terms}=await eligible(tx,input.contractId,userId,now);
        const [project]=await tx.select({id:projects.id}).from(projects).where(and(eq(projects.id,input.projectId),eq(projects.tenantId,engagement.tenantId)));
        if(!project||!terms.studioProjectIds?.includes(project.id)||(terms.studioTrial&&(!terms.studioTrial.modes.includes(input.mode)||input.durationMs>terms.studioTrial.maxDurationMs)))throw unavailable();
        const scope={product:'studio' as const,tenantId:engagement.tenantId,projectId:project.id};
        let source;
        if(input.mode!=='text'){
          const [row]=await tx.select({artifact:privateArtifactRevisions,grant:studioArtifactRights}).from(privateArtifactRevisions)
            .innerJoin(studioArtifactRights,and(eq(studioArtifactRights.artifactId,privateArtifactRevisions.artifactId),eq(studioArtifactRights.contractId,contract.id)))
            .where(and(eq(privateArtifactRevisions.artifactId,input.artifactId),eq(privateArtifactRevisions.tenantId,scope.tenantId),eq(privateArtifactRevisions.projectId,scope.projectId),
              eq(privateArtifactRevisions.product,'studio'),isNotNull(privateArtifactRevisions.readyAt),isNull(privateArtifactRevisions.retiredAt),isNull(studioArtifactRights.revokedAt)));
          if(!row||row.grant.termsSha256!==contract.termsSha256||row.grant.revisionId!==row.artifact.revisionId||row.grant.sha256!==row.artifact.sha256||
            row.grant.approvedAt>now||row.grant.rightsUntil<=now||row.grant.retainUntil<=now||!Array.isArray(row.grant.capabilities)||!row.grant.capabilities.includes('video-generation')||
            !(input.mode==='image'?row.artifact.contentType==='image/png':input.mode==='audio'?['audio/wav','audio/mpeg','audio/flac'].includes(row.artifact.contentType):row.artifact.contentType==='video/mp4'))throw unavailable();
          source={artifactId:row.artifact.artifactId,revisionId:row.artifact.revisionId,sha256:row.artifact.sha256,rightsDecisionId:row.grant.id};
        }
        const request=videoRequestSchema.parse({scope,mode:input.mode,prompt:input.prompt,aspectRatio:input.aspectRatio,...(input.resolution?{resolution:input.resolution}:{}),
          ...(input.mode==='video'?{sourceDurationMs:input.durationMs,source}:input.mode==='text'?{durationMs:input.durationMs}:{durationMs:input.durationMs,source})});
        const [prior]=await tx.select().from(studioVideoRequests).where(and(eq(studioVideoRequests.contractId,contract.id),eq(studioVideoRequests.requestedBy,userId),eq(studioVideoRequests.operationKey,input.operationKey)));
        if(prior){
          if(prior.termsSha256!==contract.termsSha256||JSON.stringify(videoRequestSchema.parse(prior.request))!==JSON.stringify(request))throw new Error('Video request conflict.');
          return {id:prior.id,status:prior.status};
        }
        const [usage]=await tx.select({count:sql<string>`count(*)::text`}).from(studioVideoRequests)
          .where(and(eq(studioVideoRequests.contractId,contract.id),sql`${studioVideoRequests.createdAt} > clock_timestamp() - interval '24 hours'`));
        if(BigInt(usage.count)>=20n)throw new Error('Daily video intake allowance reached.');
        if(terms.studioTrial){
          const [total]=await tx.select({count:sql<string>`count(*)::text`}).from(studioVideoRequests).where(eq(studioVideoRequests.contractId,contract.id));
          if(BigInt(total.count)>=BigInt(terms.studioTrial.maxAttempts))throw new Error('Trial request allowance reached.');
        }
        const [created]=await tx.insert(studioVideoRequests).values({contractId:contract.id,projectId:project.id,requestedBy:userId,operationKey:input.operationKey,termsSha256:contract.termsSha256,request})
          .returning({id:studioVideoRequests.id,status:studioVideoRequests.status});
        return created;
      });
    },
    async list(contractId:string,userId:string,now=new Date()){
      const {contract,terms}=await eligible(database,id.parse(contractId),userId,now);
      const rows=await database.select({id:studioVideoRequests.id,projectId:studioVideoRequests.projectId,status:studioVideoRequests.status,createdAt:studioVideoRequests.createdAt,request:studioVideoRequests.request,job:sharedJobs.state})
        .from(studioVideoRequests).leftJoin(sharedJobs,eq(sharedJobs.id,studioVideoRequests.jobId))
        .where(and(eq(studioVideoRequests.contractId,contract.id),eq(studioVideoRequests.requestedBy,userId),eq(studioVideoRequests.termsSha256,contract.termsSha256)))
        .orderBy(desc(studioVideoRequests.createdAt),desc(studioVideoRequests.id)).limit(50);
      return rows.filter(row=>terms.studioProjectIds?.includes(row.projectId)).map(row=>{
        const request=videoRequestSchema.parse(row.request);
        return {id:row.id,projectId:row.projectId,mode:request.mode,status:row.job?.status??row.status,createdAt:row.createdAt};
      });
    },
    async review(raw:unknown,actor:string,signal:AbortSignal,now=new Date()){
      const input=reviewSchema.parse(raw);
      if(!actor||actor.length>255)throw unavailable();
      return database.transaction(async tx=>{
        const [row]=await tx.select().from(studioVideoRequests).where(eq(studioVideoRequests.id,input.id)).for('update');
        if(!row||row.status!=='submitted')throw unavailable();
        const reviewed={reviewedBy:actor,reviewEvidenceRef:input.evidenceRef,reviewedAt:now};
        if(input.action==='reject'){
          await tx.update(studioVideoRequests).set({...reviewed,status:'rejected'}).where(eq(studioVideoRequests.id,row.id));
          return {status:'rejected'};
        }
        if(process.env.MKETY_STUDIO_VIDEO_QUEUE_ENABLED!=='true')throw unavailable();
        const {contract,engagement,terms}=await eligible(tx,row.contractId,row.requestedBy,now);
        const [approval]=await tx.select().from(studioVideoApprovals).where(and(eq(studioVideoApprovals.id,input.approvalId),eq(studioVideoApprovals.contractId,contract.id),
          eq(studioVideoApprovals.projectId,row.projectId),eq(studioVideoApprovals.enabled,true))).for('update');
        if(!approval||row.termsSha256!==contract.termsSha256||approval.termsSha256!==contract.termsSha256)throw unavailable();
        const prepared=await prepareStudioVideoPlan({contract:{productKey:'studio',tenantId:engagement.tenantId,engagementId:engagement.id},
          contractId:contract.id,termsSha256:contract.termsSha256,requestedBy:row.requestedBy,operationKey:row.operationKey,
          reviewEvidenceRef:input.evidenceRef,request:row.request,policy:approval.policy},now);
        if(!studioEconomicQuoteEligible({currency:terms.currency,trial:Boolean(terms.studioTrial),paymentPercent:terms.studioPromotionPercent??100,capability:'video-generation',quote:prepared.pricing,requireFullCost:process.env.MKETY_STUDIO_FULL_COST_REQUIRED==='true'}))throw unavailable();
        if(!supportedStudioVideoDuration(prepared.plan.request.mode==='video'?prepared.plan.request.sourceDurationMs:prepared.plan.request.durationMs))throw unavailable();
        await createStudioVideoApprovals(tx).authorize(prepared.plan,signal,now);
        signal.throwIfAborted();
        const job=await persistStudioVideoPlan(tx,prepared,createPostgresJobDelivery(tx,{maxAttempts:3,leaseMs:600000,retryDelayMs:30000}));
        // The outbox/job and funded hold commit together, or neither does.
        const hold=await createProductContractService(tx).reserveStudioVideoQueueFunding(prepared.plan.contract,contract.id,
          prepared.plan.termsSha256,job.jobId,prepared.pricing.reserved,prepared.plan.policy.rateVersion,prepared.pricing.price,now);
        if(!hold.created)throw unavailable();
        signal.throwIfAborted();
        await tx.update(studioVideoRequests).set({...reviewed,status:'queued',jobId:job.jobId}).where(eq(studioVideoRequests.id,row.id));
        return {status:'queued',jobId:job.jobId};
      });
    },
    pending:()=>database.select().from(studioVideoRequests).where(eq(studioVideoRequests.status,'submitted')).orderBy(studioVideoRequests.createdAt).limit(50),
  };
}
