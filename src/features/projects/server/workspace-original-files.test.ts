/** @jest-environment node */
import { privateArtifactRevisions, tenants, workspaceOriginalFiles, workspaceResearchQuotaEvents, workspaceResearchQuotas } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createWorkspaceOriginalFiles } from './workspace-original-files';
import { createWorkspaceResearchQuotas } from './workspace-research-quota';

it('reserves original storage once, isolates owners and counts pending and hidden storage',async()=>{
  const fixture=await enterprisePostgres([privateArtifactRevisions,tenants,workspaceOriginalFiles,workspaceResearchQuotaEvents,workspaceResearchQuotas]);
  try{
    const {database}=fixture;
    const [tenant]=await database.insert(tenants).values({name:'Fixture',slug:'fixture'}).returning();
    const scope={tenantId:tenant.id,projectId:crypto.randomUUID(),userId:'owner'};
    const library=createWorkspaceOriginalFiles(database,scope);
    const other=createWorkspaceOriginalFiles(database,{...scope,userId:'other'});
    const signal=new AbortController().signal;
    const policy=createWorkspaceResearchQuotas(database);
    await policy.save({tenantId:tenant.id,expectedVersion:0,maxRequests:60,maxBytes:32000000,maxOriginalFiles:1,maxOriginalBytes:8000000,reason:'Fixture allowance'},'ops');
    const input={name:'fixture.zip',operationKey:crypto.randomUUID(),sha256:'a'.repeat(64),byteLength:3000000};
    const first=await library.reserve(input,signal);
    expect(await library.reserve(input,signal)).toEqual(first);
    expect(await library.find(first.id)).toMatchObject({name:input.name,readyAt:null});
    expect(await other.find(first.id)).toBeNull();
    await expect(other.reserve({...input,operationKey:crypto.randomUUID()},signal)).rejects.toThrow('allowance');
    await expect(library.reserve({...input,name:'different.zip'},signal)).rejects.toThrow('conflict');
    expect(await other.hide(first.id)).toBe(false);
    expect(await library.hide(first.id)).toBe(true);
    expect(await library.find(first.id)).toBeNull();
    await expect(library.reserve({...input,operationKey:crypto.randomUUID()},signal)).rejects.toThrow('allowance');
    expect(await database.select().from(privateArtifactRevisions)).toHaveLength(1);
  }finally{await fixture.client.close();}
});
