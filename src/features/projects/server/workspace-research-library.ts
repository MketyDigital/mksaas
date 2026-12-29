import { and, desc, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { workspaceResearchSources as sources } from '@/shared/db/schema';

import { lockWorkspaceResearchQuota } from './workspace-research-quota';

const scopeSchema=z.strictObject({tenantId:z.uuid(),projectId:z.uuid(),userId:z.string().min(1).max(255)});
const sourceSchema=z.strictObject({name:z.string().min(1).max(200),content:z.string().min(1).max(16000),sourceUrl:z.string().url().max(1800).optional()});
type Scope=z.infer<typeof scopeSchema>;
const owner=(scope:Scope)=>and(eq(sources.tenantId,scope.tenantId),eq(sources.projectId,scope.projectId),eq(sources.userId,scope.userId));
const summary={id:sources.id,name:sources.name,byteLength:sources.byteLength,createdAt:sources.createdAt};
const detail={...summary,content:sources.content,sourceUrl:sources.sourceUrl};
/** Only persist prepared text after explicit user opt-in. Raw archives are
 * never stored by this service. The tenant lock serializes storage admission
 * across users/projects and policy edits; lower limits never delete existing copies. */
export function createWorkspaceResearchLibrary(database:Database,rawScope:Scope){
  const scope=scopeSchema.parse(rawScope);
  return {
    async save(raw:unknown){
      const source=sourceSchema.parse(raw);
      const byteLength=new TextEncoder().encode(source.content).byteLength;
      if(!source.content.trim()||source.content.includes('\0')||source.name.includes('\0')||byteLength>16000)throw new Error('Reference unavailable.');
      if(source.sourceUrl){const url=new URL(source.sourceUrl);if(url.protocol!=='https:'||url.username||url.password)throw new Error('Reference unavailable.');}
      const fingerprint=createHash('sha256').update(JSON.stringify([source.name,source.content,source.sourceUrl??null])).digest('hex');
      return database.transaction(async tx=>{
        const {row}=await lockWorkspaceResearchQuota(tx,scope.tenantId);
        const [prior]=await tx.select(summary).from(sources).where(and(owner(scope),eq(sources.fingerprint,fingerprint)));
        if(prior)return prior;
        const [usage]=await tx.select({files:sql<string>`count(*)::text`,bytes:sql<string>`coalesce(sum(${sources.byteLength}),0)::text`})
          .from(sources).where(eq(sources.tenantId,scope.tenantId));
        if(BigInt(usage.files)+1n>BigInt(row.maxStoredFiles)||BigInt(usage.bytes)+BigInt(byteLength)>BigInt(row.maxStoredBytes))return null;
        const [created]=await tx.insert(sources).values({...scope,...source,byteLength,fingerprint}).returning(summary);
        return created;
      });
    },
    async list(offset=0){
      if(!Number.isInteger(offset)||offset<0||offset>1000)throw new Error('Reference page unavailable.');
      const rows=await database.select(summary).from(sources).where(owner(scope)).orderBy(desc(sources.createdAt),desc(sources.id)).limit(51).offset(offset);
      return {sources:rows.slice(0,50),nextOffset:rows.length>50?offset+50:null};
    },
    async read(id:string){
      if(!z.uuid().safeParse(id).success)return null;
      const [row]=await database.select(detail).from(sources).where(and(owner(scope),eq(sources.id,id)));
      return row??null;
    },
    async remove(id:string){
      if(!z.uuid().safeParse(id).success)return false;
      return database.transaction(async tx=>{
        await lockWorkspaceResearchQuota(tx,scope.tenantId);
        const [row]=await tx.delete(sources).where(and(owner(scope),eq(sources.id,id))).returning({id:sources.id});
        return Boolean(row);
      });
    },
  };
}
