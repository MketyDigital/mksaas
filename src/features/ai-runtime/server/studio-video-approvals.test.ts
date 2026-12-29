/** @jest-environment node */
import { externalIdentities, productContracts, productEngagements, projects, studioVideoApprovals } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioVideoApprovals } from './studio-video-approvals';
import { prepareStudioVideoPlan } from './studio-video-plan';

it('requires immutable per-agreement reviewed license policy, enabled state and named seat',async()=>{
  const fixture=await enterprisePostgres([externalIdentities,productContracts,productEngagements,projects,studioVideoApprovals]);
  const prior=process.env.MKETY_STUDIO_VIDEO_ENABLED;
  try{
    const {database,client}=fixture;
    await client.exec('CREATE TABLE saas_template.tenant_memberships (tenant_id uuid NOT NULL, user_id text NOT NULL)');
    const tenantId=crypto.randomUUID(),now=new Date();
    const [project]=await database.insert(projects).values({tenantId,name:'Video',slug:'video'}).returning();
    const [engagement]=await database.insert(productEngagements).values({tenantId,productKey:'studio',engagementKey:'video'}).returning();
    const terms={legalVersion:'v1',parties:'Fixture',signatorySubject:'signer',studioProjectIds:[project.id],startsAt:'2026-01-01T00:00:00Z',endsAt:'2099-01-01T00:00:00Z',
      currency:'USD',commitmentMinor:'1000',minimumFundingMinor:'1000',serviceFeeMinor:'0',spendingLimitMinor:'1000',fundingMode:'full_period',engagementType:'fixed_project',
      capabilities:['video-generation'],rateVersion:'r1',rightsAndData:'Reviewed',serviceAndCancellation:'Fixture'};
    const [contract]=await database.insert(productContracts).values({engagementId:engagement.id,version:1,planVersionId:crypto.randomUUID(),terms,termsSha256:'a'.repeat(64),
      status:'active',createdBy:'ops',acceptedAt:now,provisionedAt:now,startsAt:new Date(terms.startsAt),endsAt:new Date(terms.endsAt)}).returning();
    await database.insert(externalIdentities).values({userId:'fixture-user',provider:'zitadel',subject:'signer'});
    await client.exec("INSERT INTO saas_template.tenant_memberships VALUES ('"+tenantId+"','fixture-user')");
    const policy={routeId:crypto.randomUUID(),model:'LTX-2.5',codeRevision:'b'.repeat(40),imageDigest:'sha256:'+'c'.repeat(64),weightsManifestSha256:'d'.repeat(64),
      licenseEvidenceRef:'reviewed-license',licenseExpiresAt:'2099-01-01T00:00:00Z',approvedBy:'ops',pipelineVersion:'v1',rateVersion:'r1',modes:['text'],
      maxDurationMs:10000,maxAllocatedSeconds:120,minorPerGpuSecond:'1',usdMicrosPerGpuSecond:'1000',minReplicas:0,maxReplicas:1,accelerator:'a100'};
    const license={basis:'reviewed-community-eligibility',licenseSha256:'e'.repeat(64),acceptableUseSha256:'f'.repeat(64),
      eligibilityEvidenceRef:'review-eligibility',downstreamTermsEvidenceRef:'review-terms',provenanceEvidenceRef:'review-provenance',
      tradeComplianceEvidenceRef:'review-trade',runtimeAcceptanceEvidenceRef:'review-runtime'};
    const input={contractId:contract.id,projectId:project.id,termsSha256:contract.termsSha256,policy,license};
    const service=createStudioVideoApprovals(database);
    const {plan}=await prepareStudioVideoPlan({contract:{tenantId,engagementId:engagement.id,productKey:'studio'},contractId:contract.id,termsSha256:contract.termsSha256,
      requestedBy:'fixture-user',operationKey:crypto.randomUUID(),reviewEvidenceRef:'review-request',policy,request:{scope:{product:'studio',tenantId,projectId:project.id},mode:'text',prompt:'Fixture',aspectRatio:'16:9',durationMs:5000}});
    const signal=new AbortController().signal;
    process.env.MKETY_STUDIO_VIDEO_ENABLED='true';
    await expect(service.authorize(plan,signal)).rejects.toThrow('unavailable');
    await expect(service.approve({...input,termsSha256:'f'.repeat(64)},'ops')).rejects.toThrow('unavailable');
    const {id}=await service.approve(input,'ops');
    await expect(service.authorize(plan,signal)).rejects.toThrow('unavailable');
    await service.setEnabled(id,true,'ops');
    await expect(service.authorize(plan,signal)).resolves.toBeUndefined();
    await expect(service.authorize(plan,signal,new Date('2098-12-31T23:59:00Z'),120000)).rejects.toThrow('unavailable');
    await expect(service.authorize(plan,signal,new Date('2098-12-31T23:59:00Z'))).resolves.toBeUndefined();
    await expect(service.authorize({...plan,requestedBy:'other'},signal)).rejects.toThrow('unavailable');
    await expect(service.authorize({...plan,policy:{...plan.policy,maxAllocatedSeconds:121}},signal)).rejects.toThrow('unavailable');
    await service.setEnabled(id,false,'ops');
    await expect(service.authorize(plan,signal)).rejects.toThrow('unavailable');
  }finally{
    if(prior===undefined)delete process.env.MKETY_STUDIO_VIDEO_ENABLED;else process.env.MKETY_STUDIO_VIDEO_ENABLED=prior;
    await fixture.client.close();
  }
});
