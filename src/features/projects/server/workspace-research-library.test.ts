/** @jest-environment node */
import { tenants, workspaceResearchQuotaEvents, workspaceResearchQuotas, workspaceResearchSources } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createWorkspaceResearchLibrary } from './workspace-research-library';
import { createWorkspaceResearchQuotas } from './workspace-research-quota';

it('deduplicates private extracts, enforces cumulative tenant capacity and preserves reads after lowering limits',async()=>{
  const fixture=await enterprisePostgres([tenants,workspaceResearchQuotas,workspaceResearchQuotaEvents,workspaceResearchSources]);
  try{
    const {database}=fixture;
    const [tenant]=await database.insert(tenants).values({name:'Fixture',slug:'fixture'}).returning();
    const scope={tenantId:tenant.id,projectId:crypto.randomUUID(),userId:'owner'};
    const library=createWorkspaceResearchLibrary(database,scope);
    const other=createWorkspaceResearchLibrary(database,{...scope,userId:'other'});
    const anotherProject=createWorkspaceResearchLibrary(database,{...scope,projectId:crypto.randomUUID()});
    const policy=createWorkspaceResearchQuotas(database);
    await policy.save({tenantId:tenant.id,expectedVersion:0,maxRequests:60,maxBytes:32000000,maxStoredFiles:1,maxStoredBytes:10,reason:'Fixture storage policy'},'ops');
    const source={name:'source.txt',content:'hello'};
    const first=await library.save(source);
    expect(first).toBeTruthy();
    expect(await library.save(source)).toEqual(first);
    expect(await other.save(source)).toBeNull();
    expect(await anotherProject.save(source)).toBeNull();
    expect(await other.read(first!.id)).toBeNull();
    expect(await other.remove(first!.id)).toBe(false);
    await policy.save({tenantId:tenant.id,expectedVersion:1,maxRequests:60,maxBytes:32000000,maxStoredFiles:0,maxStoredBytes:0,reason:'Pause new storage'},'ops');
    expect(await library.read(first!.id)).toMatchObject(source);
    expect((await library.list()).sources).toHaveLength(1);
    expect(await library.remove(first!.id)).toBe(true);
    expect(await library.read(first!.id)).toBeNull();
    expect(await library.save(source)).toBeNull();
  }finally{await fixture.client.close();}
});
