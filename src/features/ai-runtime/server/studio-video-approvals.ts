import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { productTerms, studioContractRole } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { externalIdentities, privateArtifactRevisions, productContracts, productEngagements, projects, studioArtifactRights, studioVideoApprovals, tenantMemberships } from '@/shared/db/schema';

import { type StudioVideoPlan, studioVideoPolicy } from './studio-video-plan';

const digest=z.string().regex(/^[a-f0-9]{64}$/);
const ref=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/);
const licenseSchema=z.strictObject({basis:z.enum(['reviewed-community-eligibility','paid-commercial-agreement']),
  licenseSha256:digest, acceptableUseSha256:digest, eligibilityEvidenceRef:ref, downstreamTermsEvidenceRef:ref,
  provenanceEvidenceRef:ref, tradeComplianceEvidenceRef:ref, runtimeAcceptanceEvidenceRef:ref});
const inputSchema=z.strictObject({contractId:z.uuid(),projectId:z.uuid(),termsSha256:digest,policy:z.record(z.string(),z.unknown()),license:licenseSchema});
const unavailable=()=>new Error('Studio video approval unavailable.');
type ReadDb=Pick<Database,'select'>;
async function agreement(database:ReadDb,contractId:string,projectId:string,now:Date){
  const [row]=await database.select({contract:productContracts,engagement:productEngagements})
    .from(productContracts).innerJoin(productEngagements,eq(productEngagements.id,productContracts.engagementId))
    .innerJoin(projects,and(eq(projects.id,projectId),eq(projects.tenantId,productEngagements.tenantId)))
    .where(and(eq(productContracts.id,contractId),eq(productEngagements.productKey,'studio')));
  if(!row||row.contract.status!=='active'||!row.contract.acceptedAt||!row.contract.provisionedAt||
    row.contract.startsAt>now||row.contract.endsAt<=now)throw unavailable();
  const terms=productTerms.parse(row.contract.terms);
  if(!terms.studioProjectIds?.includes(projectId)||!terms.capabilities.includes('video-generation')||(terms.studioTrial&&process.env.MKETY_STUDIO_TRIALS_ENABLED!=='true'))throw unavailable();
  return {...row,terms};
}
/** Approval is evidence of an operator review, not a license grant. All
 * evidence references must point to records reviewed outside the API. */
export function createStudioVideoApprovals(database:Pick<Database,'select'|'transaction'>){
  return {
    async approve(raw:unknown,actor:string,now=new Date()){
      const input=inputSchema.parse(raw);
      const policy=studioVideoPolicy.parse({...input.policy,approvedBy:actor});
      if(Date.parse(policy.licenseExpiresAt)<=now.getTime())throw unavailable();
      return database.transaction(async tx=>{
        const current=await agreement(tx,input.contractId,input.projectId,now);
        if(current.contract.termsSha256!==input.termsSha256||current.terms.rateVersion!==policy.rateVersion)throw unavailable();
        const [row]=await tx.insert(studioVideoApprovals).values({contractId:input.contractId,projectId:input.projectId,
          routeId:policy.routeId,termsSha256:input.termsSha256,policy,license:input.license,approvedBy:actor,changedBy:actor,approvedAt:now,changedAt:now})
          .onConflictDoNothing().returning({id:studioVideoApprovals.id});
        if(!row)throw unavailable();
        return row;
      });
    },
    async setEnabled(id:string,enabled:boolean,actor:string,now=new Date()){
      if(!z.uuid().safeParse(id).success||!ref.safeParse(actor).success)throw unavailable();
      await database.transaction(async tx=>{
        const [row]=await tx.select().from(studioVideoApprovals).where(eq(studioVideoApprovals.id,id)).for('update');
        if(!row)throw unavailable();
        if(enabled){
          const policy=studioVideoPolicy.parse(row.policy);
          licenseSchema.parse(row.license);
          const current=await agreement(tx,row.contractId,row.projectId,now);
          if(current.contract.termsSha256!==row.termsSha256||current.terms.rateVersion!==policy.rateVersion||Date.parse(policy.licenseExpiresAt)<=now.getTime())throw unavailable();
        }
        await tx.update(studioVideoApprovals).set({enabled,changedBy:actor,changedAt:now}).where(eq(studioVideoApprovals.id,id));
      });
    },
    list:()=>database.select().from(studioVideoApprovals).orderBy(desc(studioVideoApprovals.changedAt)).limit(100),
    /** Trusted queue boundary: no customer-provided route, license or rights
     * evidence can override the persisted approval. Recheck before dispatch. */
    async authorize(plan:StudioVideoPlan,signal:AbortSignal,now=new Date(),requiredWindowMs=0){
      signal.throwIfAborted();
      if(process.env.MKETY_STUDIO_VIDEO_ENABLED!=='true'||plan.request.scope.product!=='studio')throw unavailable();
      const {projectId,tenantId}=plan.request.scope;
      const current=await agreement(database,plan.contractId,projectId,now);
      if(!Number.isSafeInteger(requiredWindowMs)||requiredWindowMs<0||requiredWindowMs>600000)throw unavailable();
      const validThrough=now.getTime()+requiredWindowMs;
      if(current.contract.endsAt.getTime()<=validThrough)throw unavailable();
      const trial=current.terms.studioTrial;
      const duration=plan.request.mode==='video'?plan.request.sourceDurationMs:plan.request.durationMs;
      if(trial&&(!trial.modes.includes(plan.request.mode)||duration>trial.maxDurationMs))throw unavailable();
      if(current.engagement.id!==plan.contract.engagementId||current.engagement.tenantId!==tenantId||plan.contract.tenantId!==tenantId||
        current.contract.termsSha256!==plan.termsSha256||current.terms.rateVersion!==plan.policy.rateVersion)throw unavailable();
      const [row]=await database.select().from(studioVideoApprovals).where(and(eq(studioVideoApprovals.contractId,plan.contractId),
        eq(studioVideoApprovals.projectId,projectId),eq(studioVideoApprovals.routeId,plan.policy.routeId),eq(studioVideoApprovals.enabled,true)));
      if(!row||row.termsSha256!==plan.termsSha256||row.approvedAt>now)throw unavailable();
      licenseSchema.parse(row.license);
      const policy=studioVideoPolicy.parse(row.policy);
      if(JSON.stringify(policy)!==JSON.stringify(studioVideoPolicy.parse(plan.policy))||Date.parse(policy.licenseExpiresAt)<=validThrough)throw unavailable();
      const seats=await database.select({subject:externalIdentities.subject}).from(externalIdentities)
        .innerJoin(tenantMemberships,and(eq(tenantMemberships.userId,plan.requestedBy),eq(tenantMemberships.tenantId,tenantId)))
        .where(and(eq(externalIdentities.userId,plan.requestedBy),eq(externalIdentities.provider,'zitadel'))).limit(2);
      if(seats.length!==1||!studioContractRole(current.terms,seats[0]!.subject))throw unavailable();
      if(plan.request.mode!=='text'){
        const source=plan.request.source;
        const [match]=await database.select({grant:studioArtifactRights,artifact:privateArtifactRevisions}).from(studioArtifactRights)
          .innerJoin(privateArtifactRevisions,eq(privateArtifactRevisions.artifactId,studioArtifactRights.artifactId))
          .where(and(eq(studioArtifactRights.id,source.rightsDecisionId),eq(studioArtifactRights.contractId,plan.contractId),
            eq(privateArtifactRevisions.artifactId,source.artifactId),eq(privateArtifactRevisions.tenantId,tenantId),eq(privateArtifactRevisions.projectId,projectId),
            eq(privateArtifactRevisions.product,'studio'),isNotNull(privateArtifactRevisions.readyAt),isNull(privateArtifactRevisions.retiredAt),isNull(studioArtifactRights.revokedAt)));
        if(!match||match.grant.termsSha256!==plan.termsSha256||match.grant.revisionId!==source.revisionId||match.artifact.revisionId!==source.revisionId||
          match.grant.sha256!==source.sha256||match.artifact.sha256!==source.sha256||match.grant.approvedAt>now||match.grant.rightsUntil.getTime()<=validThrough||
          match.grant.retainUntil.getTime()<=validThrough||!Array.isArray(match.grant.capabilities)||!match.grant.capabilities.includes('video-generation'))throw unavailable();
      }
      signal.throwIfAborted();
    },
  };
}
