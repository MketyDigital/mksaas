/** @jest-environment node */
import { externalIdentities, productContracts, productEngagements, projects, sharedJobs, studioVideoApprovals, studioVideoPlans, studioVideoRequests } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioVideoRequests } from './studio-video-requests';

it('records private idempotent production intake, rejects cross-seat reads, and never queues without explicit review',async()=>{
  const fixture=await enterprisePostgres([externalIdentities,productContracts,productEngagements,projects,sharedJobs,studioVideoApprovals,studioVideoPlans,studioVideoRequests]);
  try{
    const {database,client}=fixture;
    await client.exec('CREATE TABLE saas_template.tenant_memberships (tenant_id uuid NOT NULL, user_id text NOT NULL)');
    const tenantId=crypto.randomUUID(),now=new Date();
    const [project]=await database.insert(projects).values({tenantId,name:'Video',slug:'video'}).returning();
    const [engagement]=await database.insert(productEngagements).values({tenantId,productKey:'studio',engagementKey:'video'}).returning();
    const terms={legalVersion:'v1',parties:'Fixture',signatorySubject:'signer',memberSubjects:['member'],studioProjectIds:[project.id],startsAt:'2026-01-01T00:00:00Z',endsAt:'2099-01-01T00:00:00Z',currency:'USD',
      commitmentMinor:'1000',minimumFundingMinor:'1000',serviceFeeMinor:'0',spendingLimitMinor:'1000',fundingMode:'full_period',engagementType:'fixed_project',capabilities:['video-generation'],rateVersion:'r1',rightsAndData:'Reviewed',serviceAndCancellation:'Fixture'};
    const [contract]=await database.insert(productContracts).values({engagementId:engagement.id,version:1,planVersionId:crypto.randomUUID(),terms,termsSha256:'a'.repeat(64),status:'active',createdBy:'ops',acceptedAt:now,provisionedAt:now,startsAt:new Date(terms.startsAt),endsAt:new Date(terms.endsAt)}).returning();
    await database.insert(externalIdentities).values([{userId:'owner',provider:'zitadel',subject:'signer'},{userId:'member',provider:'zitadel',subject:'member'}]);
    await client.exec("INSERT INTO saas_template.tenant_memberships VALUES ('"+tenantId+"','owner'),('"+tenantId+"','member')");
    const service=createStudioVideoRequests(database);
    const input={contractId:contract.id,projectId:project.id,operationKey:crypto.randomUUID(),mode:'text',prompt:'Fixture',aspectRatio:'16:9',durationMs:5000};
    const first=await service.submit(input,'owner');
    expect(await service.submit(input,'owner')).toEqual(first);
    await expect(service.submit({...input,prompt:'Changed'},'owner')).rejects.toThrow('conflict');
    expect(await service.list(contract.id,'member')).toEqual([]);
    await expect(service.submit(input,'outsider')).rejects.toThrow('unavailable');
    expect(await database.select().from(sharedJobs)).toEqual([]);
    await service.review({action:'reject',id:first.id,evidenceRef:'fixture-review'},'ops',new AbortController().signal);
    expect(await service.list(contract.id,'owner')).toMatchObject([{id:first.id,status:'rejected'}]);
    expect(await database.select().from(sharedJobs)).toEqual([]);
  }finally{await fixture.client.close();}
});
