/** @jest-environment node */
import { privateArtifactRevisions, sharedJobs, tenants, workspaceOriginalFiles, workspaceResearchQuotaEvents, workspaceResearchQuotas } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createWorkspaceOriginalRetention } from './workspace-original-retention';
import { createWorkspaceOriginalFiles } from './workspace-original-files';
import { createWorkspaceResearchQuotas } from './workspace-research-quota';

it('reserves original storage once, isolates owners and counts pending and hidden storage',async()=>{
  const fixture=await enterprisePostgres([privateArtifactRevisions,sharedJobs,tenants,workspaceOriginalFiles,workspaceResearchQuotaEvents,workspaceResearchQuotas]);
  const prior=process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_ENABLED;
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
    const [revision]=await database.select().from(privateArtifactRevisions);
    const identity={tenantId:tenant.id,projectId:scope.projectId,artifactId:first.id,revisionId:revision.revisionId,sha256:revision.sha256};
    const review={...identity,account:'fixtureaccount',container:'private-originals',evidenceRef:'reviewed',legalAndDependencyReviewComplete:true};
    const retention=createWorkspaceOriginalRetention(database);
    const later=new Date(Date.now()+901000),after=new Date(later.getTime()+901000);
    await expect(retention.retire(review,'reviewer')).rejects.toThrow('unavailable');
    await retention.retire(review,'reviewer',later);
    const remove=jest.fn().mockResolvedValue(undefined);
    delete process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_ENABLED;
    await expect(retention.deleteExact(identity,'second',remove,after)).rejects.toThrow('unavailable');
    process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_ENABLED='true';
    await expect(retention.deleteExact(identity,'reviewer',remove,after)).rejects.toThrow('unavailable');
    expect(remove).not.toHaveBeenCalled();
    await retention.deleteExact(identity,'second',remove,after);
    expect(remove).toHaveBeenCalledTimes(1);
    await expect(library.reserve({...input,operationKey:crypto.randomUUID()},signal)).rejects.toThrow('allowance');
    const confirm={...identity,purgeEvidenceRef:'independent-review',physicalPurgeAndBackupReviewComplete:true};
    await expect(retention.confirmPurge(confirm,'second',after)).rejects.toThrow('unavailable');
    await retention.confirmPurge(confirm,'third',after);
    expect(await library.reserve({...input,operationKey:crypto.randomUUID()},signal)).toBeTruthy();
    expect(await database.select().from(privateArtifactRevisions)).toHaveLength(2);
  }finally{
    if(prior===undefined)delete process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_ENABLED;else process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_ENABLED=prior;
    await fixture.client.close();
  }
});
