import { and, desc, eq, isNotNull, like, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { privateArtifactRevisions as revisions, sharedJobs, workspaceOriginalFiles as files } from '@/shared/db/schema';
import type { PrivateArtifact } from '@/shared/infrastructure/private-artifacts';

import { lockWorkspaceResearchQuota } from './workspace-research-quota';

const target=z.strictObject({tenantId:z.uuid(),projectId:z.uuid(),artifactId:z.uuid(),revisionId:z.uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/)});
const evidence=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/);
const actorSchema=z.string().min(1).max(255);
const review=target.extend({account:z.string().regex(/^[a-z0-9]{3,24}$/),container:z.string().regex(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/),
  evidenceRef:evidence,legalAndDependencyReviewComplete:z.literal(true)});
const recorded=review.extend({actor:actorSchema,retiredAt:z.iso.datetime(),deletionActor:actorSchema.optional(),deletionAcceptedAt:z.iso.datetime().optional(),
  purgeActor:actorSchema.optional(),purgeEvidenceRef:evidence.optional(),purgeVerifiedAt:z.iso.datetime().optional()});
type Target=z.infer<typeof target>;
type Reviewed=z.infer<typeof recorded>;
type Tx=Parameters<Parameters<Database['transaction']>[0]>[0];
const unavailable=()=>new Error('Original retention review unavailable.');
const exact=(input:Target)=>and(eq(revisions.product,'ai-workspace'),eq(revisions.tenantId,input.tenantId),eq(revisions.projectId,input.projectId),
  eq(revisions.artifactId,input.artifactId),eq(revisions.revisionId,input.revisionId),eq(revisions.sha256,input.sha256),like(revisions.idempotencyKey,'workspace-original:%'));
async function locked(tx:Tx,input:Target,now:Date){
  await lockWorkspaceResearchQuota(tx,input.tenantId);
  const [row]=await tx.select({artifact:revisions,file:files}).from(revisions).innerJoin(files,eq(files.artifactId,revisions.artifactId)).where(exact(input)).for('update');
  if(!row||row.artifact.storage!=='azure-blob'||row.artifact.contentType!=='application/octet-stream'||!row.file.hiddenAt||
    now.getTime()-row.file.hiddenAt.getTime()<900000)throw unavailable();
  const [dependency]=await tx.select({id:sharedJobs.id}).from(sharedJobs)
    .where(sql`${sharedJobs.inputs} @> ${JSON.stringify({artifacts:[{artifactId:input.artifactId}]})}::jsonb`).limit(1);
  if(dependency)throw unavailable();
  return row.artifact;
}
function validateRecorded(artifact:typeof revisions.$inferSelect,input:Target){
  const approval=recorded.parse(artifact.retirementReview);
  if(!artifact.retiredAt||artifact.readyAt||approval.retiredAt!==artifact.retiredAt.toISOString()||
    Object.entries(input).some(([key,value])=>approval[key as keyof Target]!==value))throw unavailable();
  return approval;
}
/** Review only hidden originals. Separate human decisions for retirement,
 * conditional provider deletion and independently confirmed physical purge.
 * A provider 202 does not release capacity or prove backup/soft-delete expiry. */
export function createWorkspaceOriginalRetention(database:Database){
  return {
    async retire(raw:unknown,actor:string,now=new Date()){
      const input=review.parse(raw);
      actorSchema.parse(actor);
      return database.transaction(async tx=>{
        const artifact=await locked(tx,input,now);
        if(artifact.retiredAt||artifact.storageDeleteAcceptedAt)throw unavailable();
        await tx.update(revisions).set({retiredAt:now,readyAt:null,retirementReview:recorded.parse({...input,actor,retiredAt:now.toISOString()})}).where(exact(input));
      });
    },
    async deleteExact(raw:unknown,actor:string,remove:(artifact:PrivateArtifact,review:Reviewed)=>Promise<void>,now=new Date()){
      const input=target.parse(raw);actorSchema.parse(actor);
      if(process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_ENABLED!=='true')throw unavailable();
      return database.transaction(async tx=>{
        const artifact=await locked(tx,input,now);
        const approved=validateRecorded(artifact,input);
        if(artifact.storageDeleteAcceptedAt||approved.deletionActor||approved.actor===actor||now.getTime()-artifact.retiredAt!.getTime()<900000)throw unavailable();
        await remove({revision:{product:'ai-workspace',tenantId:input.tenantId,projectId:input.projectId,artifactId:input.artifactId,revisionId:input.revisionId},
          storage:artifact.storage,byteLength:artifact.byteLength,sha256:artifact.sha256,contentType:artifact.contentType},approved);
        await tx.update(revisions).set({storageDeleteAcceptedAt:now,retirementReview:{...approved,deletionActor:actor,deletionAcceptedAt:now.toISOString()}}).where(exact(input));
      });
    },
    async confirmPurge(raw:unknown,actor:string,now=new Date()){
      const input=target.extend({purgeEvidenceRef:evidence,physicalPurgeAndBackupReviewComplete:z.literal(true)}).parse(raw);
      actorSchema.parse(actor);
      if(process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_ENABLED!=='true')throw unavailable();
      const {purgeEvidenceRef,physicalPurgeAndBackupReviewComplete:_,...identity}=input;
      return database.transaction(async tx=>{
        const artifact=await locked(tx,identity,now);
        const approved=validateRecorded(artifact,identity);
        if(!artifact.storageDeleteAcceptedAt||approved.deletionAcceptedAt!==artifact.storageDeleteAcceptedAt.toISOString()||!approved.deletionActor||
          approved.purgeVerifiedAt||actor===approved.actor||actor===approved.deletionActor||now<artifact.storageDeleteAcceptedAt)throw unavailable();
        await tx.update(revisions).set({retirementReview:{...approved,purgeActor:actor,purgeEvidenceRef,purgeVerifiedAt:now.toISOString()}}).where(exact(identity));
      });
    },
    list:()=>database.select({artifactId:revisions.artifactId,revisionId:revisions.revisionId,tenantId:revisions.tenantId,projectId:revisions.projectId,sha256:revisions.sha256,
      byteLength:revisions.byteLength,hiddenAt:files.hiddenAt,retiredAt:revisions.retiredAt,storageDeleteAcceptedAt:revisions.storageDeleteAcceptedAt,
      review:revisions.retirementReview}).from(files).innerJoin(revisions,eq(files.artifactId,revisions.artifactId))
      .where(and(eq(revisions.product,'ai-workspace'),like(revisions.idempotencyKey,'workspace-original:%'),isNotNull(files.hiddenAt),
        sql`${revisions.retirementReview}->>'purgeVerifiedAt' IS NULL`)).orderBy(desc(files.hiddenAt)).limit(50),
  };
}
