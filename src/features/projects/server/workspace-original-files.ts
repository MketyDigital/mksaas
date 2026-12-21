import { and, desc, eq, isNull, like, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createHash } from 'node:crypto';

import type { Database } from '@/shared/db';
import { workspaceOriginalFiles as files, privateArtifactRevisions as revisions } from '@/shared/db/schema';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';

import { lockWorkspaceResearchQuota } from './workspace-research-quota';

export const MAX_WORKSPACE_ORIGINAL_BYTES=8_000_000;
const id=z.uuid();
const scopeSchema=z.strictObject({tenantId:id,projectId:id,userId:z.string().min(1).max(255)});
const inputSchema=z.strictObject({name:z.string().min(1).max(160).refine(name=>!/[\\/\x00-\x1f]/.test(name)&&/\.(pdf|docx|xlsx|zip|csv|txt|md|json|xml|yaml|yml|html|css|js|ts|tsx|py|sql)$/i.test(name)),
  operationKey:id,sha256:z.string().regex(/^[a-f0-9]{64}$/),byteLength:z.number().int().min(1).max(MAX_WORKSPACE_ORIGINAL_BYTES)});
const prefix='workspace-original:';
const mimeType='application/octet-stream';
type Scope=z.infer<typeof scopeSchema>;
export function createWorkspaceOriginalFiles(database:Database,rawScope:Scope){
  const scope=scopeSchema.parse(rawScope);
  const artifactScope={product:'ai-workspace' as const,tenantId:scope.tenantId,projectId:scope.projectId};
  const owner=and(eq(revisions.tenantId,scope.tenantId),eq(revisions.projectId,scope.projectId),eq(revisions.product,'ai-workspace'),
    like(revisions.idempotencyKey,prefix+'%'),eq(files.userId,scope.userId),isNull(files.hiddenAt),isNull(revisions.retiredAt));
  const projection={id:files.artifactId,name:files.name,byteLength:revisions.byteLength,readyAt:revisions.readyAt,createdAt:files.createdAt};
  return {
    async reserve(raw:unknown,signal:AbortSignal){
      const input=inputSchema.parse(raw);
      const key=prefix+createHash('sha256').update(JSON.stringify([scope.userId,input.operationKey])).digest('hex');
      signal.throwIfAborted();
      return database.transaction(async tx=>{
        const {row}=await lockWorkspaceResearchQuota(tx,scope.tenantId);
        const [prior]=await tx.select({file:files,artifact:revisions}).from(files).innerJoin(revisions,eq(revisions.artifactId,files.artifactId))
          .where(and(eq(revisions.tenantId,scope.tenantId),eq(revisions.projectId,scope.projectId),eq(revisions.product,'ai-workspace'),eq(revisions.idempotencyKey,key)));
        if(prior){
          if(prior.file.userId!==scope.userId||prior.file.name!==input.name||prior.file.hiddenAt||prior.artifact.retiredAt||
            prior.artifact.sha256!==input.sha256||prior.artifact.byteLength!==input.byteLength||prior.artifact.contentType!==mimeType||prior.artifact.storage!=='azure-blob')throw new Error('Original file operation conflict.');
        }else{
          const [usage]=await tx.select({count:sql<string>`count(*)::text`,bytes:sql<string>`coalesce(sum(${revisions.byteLength}),0)::text`}).from(revisions)
            .where(and(eq(revisions.tenantId,scope.tenantId),eq(revisions.product,'ai-workspace'),like(revisions.idempotencyKey,prefix+'%'),sql`(${revisions.storageDeleteAcceptedAt} IS NULL OR ${revisions.retirementReview}->>'purgeVerifiedAt' IS NULL)`));
          if(BigInt(usage.count)+1n>BigInt(row.maxOriginalFiles)||BigInt(usage.bytes)+BigInt(input.byteLength)>BigInt(row.maxOriginalBytes))throw new Error('Original storage allowance reached.');
        }
        const artifact=await createPostgresArtifactIndex(tx).reserveOutput({...artifactScope,idempotencyKey:key},
          {storage:'azure-blob',sha256:input.sha256,byteLength:input.byteLength,contentType:mimeType},signal);
        if(!prior)await tx.insert(files).values({artifactId:artifact.revision.artifactId,userId:scope.userId,name:input.name});
        return {id:artifact.revision.artifactId,key,scope:artifactScope};
      });
    },
    async list(offset=0){
      if(!Number.isInteger(offset)||offset<0||offset>1000)throw new Error('File page unavailable.');
      const rows=await database.select(projection).from(files).innerJoin(revisions,eq(revisions.artifactId,files.artifactId)).where(owner)
        .orderBy(desc(files.createdAt),desc(files.artifactId)).limit(51).offset(offset);
      return {files:rows.slice(0,50),nextOffset:rows.length>50?offset+50:null};
    },
    async find(artifactId:string){
      if(!id.safeParse(artifactId).success)return null;
      const [row]=await database.select(projection).from(files).innerJoin(revisions,eq(revisions.artifactId,files.artifactId)).where(and(owner,eq(files.artifactId,artifactId)));
      return row??null;
    },
    async hide(artifactId:string){
      if(!id.safeParse(artifactId).success)return false;
      return database.transaction(async tx=>{
        await lockWorkspaceResearchQuota(tx,scope.tenantId);
        const [row]=await tx.select({id:files.artifactId}).from(files).innerJoin(revisions,eq(revisions.artifactId,files.artifactId)).where(and(owner,eq(files.artifactId,artifactId)));
        if(!row)return false;
        await tx.update(files).set({hiddenAt:new Date()}).where(and(eq(files.artifactId,row.id),eq(files.userId,scope.userId)));
        return true;
      });
    },
  };
}
