import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { tenants, workspaceResearchQuotaEvents, workspaceResearchQuotas } from '@/shared/db/schema';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
const edit = z.strictObject({ tenantId:z.uuid(), expectedVersion:z.number().int().min(0).max(2147483646),
  maxRequests:z.number().int().min(0).max(10000), maxBytes:z.number().int().min(0).max(1000000000),
  maxStoredFiles:z.number().int().min(0).max(1000).optional(),maxStoredBytes:z.number().int().min(0).max(20000000).optional(),
  maxOriginalFiles:z.number().int().min(0).max(1000).optional(),maxOriginalBytes:z.number().int().min(0).max(1000000000).optional(),reason:z.string().trim().min(8).max(240) });
const project = (row:typeof workspaceResearchQuotas.$inferSelect)=>({maxRequests:row.maxRequests,maxBytes:row.maxBytes,maxStoredFiles:row.maxStoredFiles,maxStoredBytes:row.maxStoredBytes,maxOriginalFiles:row.maxOriginalFiles,maxOriginalBytes:row.maxOriginalBytes});
export async function lockWorkspaceResearchQuota(tx:Tx,tenantId:string,now?:Date){
  const [tenant]=await tx.select({id:tenants.id}).from(tenants).where(eq(tenants.id,tenantId)).for('update');
  if(!tenant)throw new Error('Workspace unavailable.');
  const [clock]=await tx.select({day:sql<string>`to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD')`}).from(tenants).where(eq(tenants.id,tenantId));
  const day=now?now.toISOString().slice(0,10):clock.day;
  await tx.insert(workspaceResearchQuotas).values({tenantId,windowDay:day}).onConflictDoNothing();
  const [row]=await tx.select().from(workspaceResearchQuotas).where(eq(workspaceResearchQuotas.tenantId,tenantId)).for('update');
  if(!row||row.windowDay>day||row.usedRequests<0||row.usedBytes<0||row.maxRequests<0||row.maxBytes<0||row.maxStoredFiles<0||row.maxStoredBytes<0||row.maxOriginalFiles<0||row.maxOriginalBytes<0)throw new Error('Research allowance unavailable.');
  return {row,day};
}
/** Tenant-wide, UTC-day resource allowance. Count attempts before extraction or
 * outbound retrieval; failed attempts remain counted. No monetary hard stop. */
export function claimWorkspaceResearch(database:Database,tenantId:string,bytes:number,now?:Date){
  if(!z.uuid().safeParse(tenantId).success||!Number.isSafeInteger(bytes)||bytes<1||bytes>2000000)throw new Error('Research allowance unavailable.');
  return database.transaction(async tx=>{
    const {row,day}=await lockWorkspaceResearchQuota(tx,tenantId,now);
    const usedRequests=row.windowDay===day?row.usedRequests:0;
    const usedBytes=row.windowDay===day?row.usedBytes:0;
    if(usedRequests+1>row.maxRequests||usedBytes+bytes>row.maxBytes)return false;
    await tx.update(workspaceResearchQuotas).set({windowDay:day,usedRequests:usedRequests+1,usedBytes:usedBytes+bytes})
      .where(eq(workspaceResearchQuotas.tenantId,tenantId));
    return true;
  });
}
export function createWorkspaceResearchQuotas(database:Database){
  return {
    async save(raw:unknown,actor:string){
      const input=edit.parse(raw);
      if(!actor||actor.length>200)throw new Error('Operator unavailable.');
      return database.transaction(async tx=>{
        const {row}=await lockWorkspaceResearchQuota(tx,input.tenantId);
        if(row.version!==input.expectedVersion)throw new Error('Research policy changed; reload.');
        const version=row.version+1;
        const next={maxRequests:input.maxRequests,maxBytes:input.maxBytes,maxStoredFiles:input.maxStoredFiles??row.maxStoredFiles,maxStoredBytes:input.maxStoredBytes??row.maxStoredBytes,maxOriginalFiles:input.maxOriginalFiles??row.maxOriginalFiles,maxOriginalBytes:input.maxOriginalBytes??row.maxOriginalBytes};
        await tx.update(workspaceResearchQuotas).set({...next,version,changedAt:new Date()}).where(eq(workspaceResearchQuotas.tenantId,input.tenantId));
        await tx.insert(workspaceResearchQuotaEvents).values({tenantId:input.tenantId,version,actor,reason:input.reason,previous:project(row),next});
        return {version};
      });
    },
    list:()=>database.select().from(workspaceResearchQuotas).orderBy(desc(workspaceResearchQuotas.changedAt)).limit(100),
    history:()=>database.select().from(workspaceResearchQuotaEvents).orderBy(desc(workspaceResearchQuotaEvents.createdAt)).limit(50),
  };
}
