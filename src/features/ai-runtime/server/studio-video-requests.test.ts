/** @jest-environment node */
import { eq } from 'drizzle-orm';
import { billingCheckouts, externalIdentities, productContractFunding, productContracts, productContractUsage, productEngagements, projects, sharedGpuSlots, sharedJobs, studioVideoApprovals, studioVideoPlans, studioVideoRequests } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createProductContractService } from '@/features/product-contracts/server/service';

import { createStudioVideoApprovals } from './studio-video-approvals';
import { createStudioVideoRequests } from './studio-video-requests';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import { studioCapabilityRequestKey, studioVideoQueueKey } from '@/features/product-contracts/server/studio-capability-keys';
import { loadStudioVideoPlan } from './studio-video-plan-store';
import { releaseFailedStudioVideoQueueFunding } from './studio-video-recovery';

it('records private idempotent production intake, rejects cross-seat reads, and never queues without explicit review',async()=>{
  const fixture=await enterprisePostgres([externalIdentities,productContractFunding,productContractUsage,productContracts,productEngagements,projects,sharedGpuSlots,sharedJobs,studioVideoApprovals,studioVideoPlans,studioVideoRequests]);
  const oldVideo=process.env.MKETY_STUDIO_VIDEO_ENABLED,oldQueue=process.env.MKETY_STUDIO_VIDEO_QUEUE_ENABLED;
  const oldRecovery=process.env.MKETY_STUDIO_VIDEO_QUEUE_RECOVERY_ENABLED;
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
    const second=await service.submit({...input,operationKey:crypto.randomUUID()},'owner');
    const policy={routeId:crypto.randomUUID(),model:'LTX-2.5',codeRevision:'b'.repeat(40),imageDigest:'sha256:'+'c'.repeat(64),weightsManifestSha256:'d'.repeat(64),
      licenseEvidenceRef:'reviewed-license',licenseExpiresAt:'2099-01-01T00:00:00Z',pipelineVersion:'v1',rateVersion:'r1',modes:['text'],
      maxDurationMs:10000,maxAllocatedSeconds:120,minorPerGpuSecond:'1',usdMicrosPerGpuSecond:'1000',minReplicas:0,maxReplicas:1,accelerator:'a100'};
    const license={basis:'reviewed-community-eligibility',licenseSha256:'e'.repeat(64),acceptableUseSha256:'f'.repeat(64),
      eligibilityEvidenceRef:'eligibility',downstreamTermsEvidenceRef:'terms',provenanceEvidenceRef:'provenance',tradeComplianceEvidenceRef:'trade',runtimeAcceptanceEvidenceRef:'runtime'};
    const approvals=createStudioVideoApprovals(database);
    const approved=await approvals.approve({contractId:contract.id,projectId:project.id,termsSha256:contract.termsSha256,policy,license},'ops');
    const quote={contractId:contract.id,projectId:project.id,mode:'text',durationMs:5000};
    expect(await service.estimate(quote,'owner')).toBeNull();
    await expect(service.estimate(quote,'outsider')).rejects.toThrow('unavailable');
    const command={action:'queue',id:second.id,approvalId:approved.id,evidenceRef:'fixture-review'};
    const signal=new AbortController().signal;
    delete process.env.MKETY_STUDIO_VIDEO_QUEUE_ENABLED;
    process.env.MKETY_STUDIO_VIDEO_ENABLED='true';
    await expect(service.review(command,'ops',signal)).rejects.toThrow('unavailable');
    process.env.MKETY_STUDIO_VIDEO_QUEUE_ENABLED='true';
    await expect(service.review(command,'ops',signal)).rejects.toThrow('unavailable');
    await approvals.setEnabled(approved.id,true,'ops');
    expect(await service.estimate(quote,'owner')).toEqual({currency:'USD',maxReservedMinor:'120',rateVersion:'r1'});
    expect(await service.estimate({...quote,mode:'image'},'owner')).toBeNull();
    expect(await service.estimate({...quote,durationMs:11000},'owner')).toBeNull();
    const scope={productKey:'studio' as const,tenantId,engagementId:engagement.id};
    await createProductContractService(database).approveProviderCostPolicy(scope,contract.id,'ops','1000000',now);
    await expect(service.review(command,'ops',signal)).rejects.toThrow('allowance exhausted');
    expect(await database.select().from(sharedJobs)).toEqual([]);
    expect(await database.select().from(studioVideoPlans)).toEqual([]);
    expect(await database.select().from(productContractUsage)).toEqual([]);
    // Synthetic completed checkout/funding only in the disposable DB fixture.
    const [checkout]=await database.insert(billingCheckouts).values({tenantId,subscriptionId:crypto.randomUUID(),
      billingPeriodId:crypto.randomUUID(),provider:'fixture',purpose:'product_contract_funding',amountExpectedMinor:1000n,currency:'USD',status:'completed'}).returning();
    await database.insert(productContractFunding).values({settlementId:crypto.randomUUID(),checkoutId:checkout.id,contractId:contract.id,amountMinor:1000n});
    const queued=await service.review(command,'ops',signal);
    const [held]=await database.select().from(productContractUsage);
    const [job]=await database.select().from(sharedJobs);
    expect(held).toMatchObject({requestKey:studioVideoQueueKey(job.id),status:'held',reservedMinor:120n,actualMinor:null});
    expect(queued).toMatchObject({status:'queued'});
    expect((await database.select().from(sharedJobs))).toHaveLength(1);
    expect((await database.select().from(studioVideoPlans))).toHaveLength(1);
    await expect(service.review(command,'ops',signal)).rejects.toThrow('unavailable');
    expect((await database.select().from(sharedJobs))).toHaveLength(1);
    expect(await service.list(contract.id,'owner')).toEqual(expect.arrayContaining([expect.objectContaining({id:second.id,status:'queued'})]));
    const ledger=createProductContractService(database);
    // A second queued quote cannot use the funds already held by the first.
    const third=await service.submit({...input,operationKey:crypto.randomUUID()},'owner');
    await database.update(productContractFunding).set({amountMinor:120n}).where(eq(productContractFunding.contractId,contract.id));
    await expect(service.review({...command,id:third.id},'ops',signal)).rejects.toThrow('allowance exhausted');
    expect(await database.select().from(sharedJobs)).toHaveLength(1);
    expect(await ledger.releaseStudioVideoQueueFunding(scope,contract.id,job.id)).toBe(false);
    const jobs=createPostgresJobDelivery(database,{maxAttempts:3,leaseMs:600000,retryDelayMs:30000});
    const leased=await jobs.claim({version:1,jobId:job.id});
    if(!leased)throw new Error('Fixture lease unavailable.');
    expect(await jobs.reserveGpu(job.id,leased.state.token,'a100')).toBe('reserved');
    const prepared=await loadStudioVideoPlan(database,job.id,tenantId,project.id);
    if(!prepared)throw new Error('Fixture plan unavailable.');
    const attempt={jobId:job.id,projectId:project.id,token:leased.state.token,attempts:leased.state.attempts,planSha256:prepared.planSha256};
    const reserve=()=>ledger.reserveStudioVideoAttempt(scope,contract.id,contract.termsSha256,attempt,prepared.pricing.reserved,'r1',prepared.pricing.price);
    await expect(reserve()).resolves.toMatchObject({created:true});
    await expect(reserve()).resolves.toMatchObject({created:false});
    const [promoted]=await database.select().from(productContractUsage);
    expect(promoted).toMatchObject({id:held.id,requestKey:studioCapabilityRequestKey(project.id,'video:'+job.id+':1'),status:'held',reservedMinor:120n});
    await jobs.settle(job.id,leased.state.token,'unknown');
    expect(await releaseFailedStudioVideoQueueFunding(database)).toBe(0);
    expect((await database.select().from(productContractUsage))[0].status).toBe('held');
    // A separate queued job cancelled before dispatch releases only its own hold.
    await database.update(productContractFunding).set({amountMinor:1000n}).where(eq(productContractFunding.contractId,contract.id));
    await service.review({...command,id:third.id},'ops',signal);
    const pending=(await database.select().from(sharedJobs)).find(candidate=>candidate.id!==job.id)!;
    await database.update(sharedJobs).set({state:{status:'failed',attempts:0},deliveryAt:null,leaseUntil:null}).where(eq(sharedJobs.id,pending.id));
    expect(await releaseFailedStudioVideoQueueFunding(database)).toBe(1);
    expect(await releaseFailedStudioVideoQueueFunding(database)).toBe(0);
    expect(await database.select().from(productContractUsage)).toEqual(expect.arrayContaining([
      expect.objectContaining({id:held.id,status:'held'}),
      expect.objectContaining({requestKey:studioVideoQueueKey(pending.id),status:'released',actualMinor:0n,actualProviderCostUsdMicros:0n}),
    ]));
    // An expired/cancelled first lease may enter reconciliation before
    // promotion. No attempt key exists and the original queue hold is intact.
    const fourth=await service.submit({...input,operationKey:crypto.randomUUID()},'owner');
    await service.review({...command,id:fourth.id},'ops',signal);
    const undispatched=(await database.select().from(sharedJobs)).find(candidate=>candidate.id!==job.id&&candidate.id!==pending.id)!;
    const interrupted=await jobs.claim({version:1,jobId:undispatched.id});
    if(!interrupted)throw new Error('Fixture lease unavailable.');
    await jobs.settle(undispatched.id,interrupted.state.token,'unknown');
    delete process.env.MKETY_STUDIO_VIDEO_QUEUE_RECOVERY_ENABLED;
    expect(await releaseFailedStudioVideoQueueFunding(database)).toBe(0);
    process.env.MKETY_STUDIO_VIDEO_QUEUE_RECOVERY_ENABLED='true';
    // Simulate a historical mixed-version attempt row. Its mere presence
    // blocks this proof, even though the queue key also remains.
    const legacyKey=studioCapabilityRequestKey(project.id,'video:'+undispatched.id+':1');
    await database.insert(productContractUsage).values({contractId:contract.id,requestKey:legacyKey,capability:'video-generation',reservedMinor:120n});
    expect(await releaseFailedStudioVideoQueueFunding(database)).toBe(0);
    await database.delete(productContractUsage).where(eq(productContractUsage.requestKey,legacyKey));
    expect(await releaseFailedStudioVideoQueueFunding(database)).toBe(1);
    expect(await releaseFailedStudioVideoQueueFunding(database)).toBe(0);
    const [terminal]=await database.select().from(sharedJobs).where(eq(sharedJobs.id,undispatched.id));
    expect(terminal.state).toEqual({status:'failed',attempts:1});
    expect(await database.select().from(productContractUsage)).toEqual(expect.arrayContaining([
      expect.objectContaining({id:held.id,status:'held'}),
      expect.objectContaining({requestKey:studioVideoQueueKey(undispatched.id),status:'released',actualMinor:0n,actualProviderCostUsdMicros:0n}),
    ]));
    const [slot]=await database.select().from(sharedGpuSlots).where(eq(sharedGpuSlots.jobId,job.id));
    expect(slot.leaseToken).toBe(leased.state.token);
  }finally{
    if(oldVideo===undefined)delete process.env.MKETY_STUDIO_VIDEO_ENABLED;else process.env.MKETY_STUDIO_VIDEO_ENABLED=oldVideo;
    if(oldQueue===undefined)delete process.env.MKETY_STUDIO_VIDEO_QUEUE_ENABLED;else process.env.MKETY_STUDIO_VIDEO_QUEUE_ENABLED=oldQueue;
    if(oldRecovery===undefined)delete process.env.MKETY_STUDIO_VIDEO_QUEUE_RECOVERY_ENABLED;else process.env.MKETY_STUDIO_VIDEO_QUEUE_RECOVERY_ENABLED=oldRecovery;
    await fixture.client.close();
  }
});
