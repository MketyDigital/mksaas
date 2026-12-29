/** @jest-environment node */
import { tenants, workspaceResearchQuotaEvents, workspaceResearchQuotas } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { claimWorkspaceResearch, createWorkspaceResearchQuotas } from './workspace-research-quota';

it('shares allowance across tenant projects, applies edits without resetting use, and rolls over on UTC day',async()=>{
  const fixture=await enterprisePostgres([tenants,workspaceResearchQuotas,workspaceResearchQuotaEvents]);
  try{
    const {database}=fixture;
    const [a,b]=await database.insert(tenants).values([{name:'A',slug:'a'},{name:'B',slug:'b'}]).returning();
    const policy=createWorkspaceResearchQuotas(database);
    const now=new Date();
    const next=new Date(now.getTime()+86400000);
    expect(await claimWorkspaceResearch(database,a.id,100,now)).toBe(true);
    await policy.save({tenantId:a.id,expectedVersion:0,maxRequests:2,maxBytes:150,reason:'Fixture policy'},'ops');
    expect(await claimWorkspaceResearch(database,a.id,51,now)).toBe(false);
    expect(await claimWorkspaceResearch(database,a.id,50,now)).toBe(true);
    expect(await claimWorkspaceResearch(database,a.id,1,now)).toBe(false);
    expect(await claimWorkspaceResearch(database,b.id,100,now)).toBe(true);
    await expect(policy.save({tenantId:a.id,expectedVersion:0,maxRequests:10,maxBytes:1000,reason:'Stale policy'},'ops')).rejects.toThrow('changed');
    expect(await claimWorkspaceResearch(database,a.id,150,next)).toBe(true);
    expect(await claimWorkspaceResearch(database,a.id,1,next)).toBe(false);
    expect(await policy.history()).toHaveLength(1);
  }finally{await fixture.client.close();}
});
