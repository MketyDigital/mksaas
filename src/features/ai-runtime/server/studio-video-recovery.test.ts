/** @jest-environment node */
import { eq } from 'drizzle-orm';

import { createProductContractService } from '@/features/product-contracts/server/service';
import { studioCapabilityRequestKey, studioGeneratedOutputKey } from '@/features/product-contracts/server/studio-capability-keys';
import { privateArtifactRevisions, productContracts, productContractUsage, productEngagements, sharedGpuSlots, sharedJobs, studioMediaJobs, studioVideoPlans } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { prepareStudioVideoPlan } from './studio-video-plan';
import { loadStudioVideoPlan } from './studio-video-plan-store';
import { recoverStudioVideoJobs, recoverStudioVideoNonDispatch } from './studio-video-recovery';

it('finalizes exactly the receipt-bound video attempt without redispatch; unknown work keeps its GPU hold',async()=>{
  const fixture=await enterprisePostgres([privateArtifactRevisions,productContracts,productContractUsage,productEngagements,sharedGpuSlots,sharedJobs,studioVideoPlans,studioMediaJobs]);
  try{
    const {database}=fixture;
    const tenantId=crypto.randomUUID(),projectId=crypto.randomUUID(),token=crypto.randomUUID();
    const now=new Date();
    const historical=new Date(now.getTime()-2*86400000);
    const expired=new Date(now.getTime()-86400000);
    const [engagement]=await database.insert(productEngagements).values({tenantId,productKey:'studio',engagementKey:'video-fixture'}).returning();
    const terms={legalVersion:'v1',parties:'Fixture',signatorySubject:'signer',studioProjectIds:[projectId],startsAt:'2026-01-01T00:00:00Z',endsAt:'2099-01-01T00:00:00Z',currency:'USD',
      commitmentMinor:'1000',minimumFundingMinor:'1000',serviceFeeMinor:'0',spendingLimitMinor:'1000',fundingMode:'full_period',engagementType:'fixed_project',
      capabilities:['video-generation'],rateVersion:'r1',rightsAndData:'Reviewed',serviceAndCancellation:'Fixture'};
    const [agreement]=await database.insert(productContracts).values({engagementId:engagement.id,version:1,planVersionId:crypto.randomUUID(),terms,termsSha256:'a'.repeat(64),
      status:'active',createdBy:'ops',acceptedAt:now,provisionedAt:now,startsAt:new Date(terms.startsAt),endsAt:new Date(terms.endsAt)}).returning();
    const contract={tenantId,productKey:'studio' as const,engagementId:engagement.id};
    const prepared=await prepareStudioVideoPlan({contract,contractId:agreement.id,termsSha256:agreement.termsSha256,requestedBy:'fixture',operationKey:crypto.randomUUID(),reviewEvidenceRef:'review',
      request:{scope:{product:'studio',tenantId,projectId},mode:'text',prompt:'Fixture',aspectRatio:'16:9',durationMs:5000},
      policy:{routeId:crypto.randomUUID(),model:'LTX-2.5',codeRevision:'a'.repeat(40),imageDigest:'sha256:'+'b'.repeat(64),weightsManifestSha256:'c'.repeat(64),licenseEvidenceRef:'fixture-license',
        licenseExpiresAt:expired.toISOString(),approvedBy:'ops',pipelineVersion:'v1',rateVersion:'r1',modes:['text'],maxDurationMs:10000,maxAllocatedSeconds:120,
        minorPerGpuSecond:'1',usdMicrosPerGpuSecond:'1000',minReplicas:0,maxReplicas:1,accelerator:'a100'}},historical);
    const [job]=await database.insert(sharedJobs).values({...prepared.admission.scope,operation:prepared.admission.operation,idempotencyKey:prepared.admission.idempotencyKey,
      requestSha256:prepared.admission.requestSha256,inputs:prepared.inputs,state:{status:'reconcile',attempts:1,token}}).returning();
    await database.insert(studioVideoPlans).values({jobId:job.id,contractId:agreement.id,planSha256:prepared.planSha256,plan:prepared.plan,createdAt:historical});
    await expect(prepareStudioVideoPlan(prepared.plan,now)).rejects.toThrow('policy unavailable');
    expect((await loadStudioVideoPlan(database,job.id,tenantId,projectId))?.planSha256).toBe(prepared.planSha256);
    await database.insert(sharedGpuSlots).values({accelerator:'a100',jobId:job.id,leaseToken:token});
    const key=studioCapabilityRequestKey(projectId,'video:'+job.id+':1');
    await database.insert(productContractUsage).values({contractId:agreement.id,requestKey:key,capability:'video-generation',reservedMinor:prepared.pricing.reserved,
      reservedProviderCostUsdMicros:prepared.pricing.providerReserved,pricingSnapshot:prepared.pricing.price});
    expect(await recoverStudioVideoJobs(database)).toEqual({videoFinalized:0,videoHeld:0});
    expect(await database.select().from(sharedGpuSlots)).toHaveLength(1);
    const [artifact]=await database.insert(privateArtifactRevisions).values({tenantId,projectId,product:'studio',idempotencyKey:studioGeneratedOutputKey(agreement.id,key),storage:'azure-blob',
      sha256:'e'.repeat(64),byteLength:100,contentType:'video/mp4',readyAt:now}).returning();
    const {routeId,provider,deployment,version}=prepared.pricing.price;
    const receipt={routeId,provider,deployment,version,providerRequestId:'fixture-terminal',
      usage:{status:'reported',units:[{meter:'allocated-gpu-seconds',quantity:'30'}]}};
    const ledger=createProductContractService(database);
    await expect(ledger.recordCapabilityReceipt(contract,agreement.id,key,receipt,[artifact.artifactId])).rejects.toThrow('review evidence');
    const videoReview={reviewId:'fixture-review',requestSha256:'d'.repeat(64),outputSha256:artifact.sha256,codeRevision:prepared.plan.policy.codeRevision,
      weightsManifestSha256:prepared.plan.policy.weightsManifestSha256,provenanceRef:'fixture-proof',durationMs:5000,safety:'passed',provenance:'passed'};
    await expect(ledger.recordCapabilityReceipt(contract,agreement.id,key,{...receipt,videoReview:{...videoReview,outputSha256:'f'.repeat(64)}},[artifact.artifactId])).rejects.toThrow('review evidence mismatch');
    await ledger.recordCapabilityReceipt(contract,agreement.id,key,{...receipt,videoReview},[artifact.artifactId]);
    await database.update(privateArtifactRevisions).set({sha256:'f'.repeat(64)}).where(eq(privateArtifactRevisions.artifactId,artifact.artifactId));
    expect(await recoverStudioVideoJobs(database)).toEqual({videoFinalized:0,videoHeld:1});
    expect(await database.select().from(sharedGpuSlots)).toHaveLength(1);
    await database.update(privateArtifactRevisions).set({sha256:artifact.sha256}).where(eq(privateArtifactRevisions.artifactId,artifact.artifactId));
    expect(await recoverStudioVideoJobs(database)).toEqual({videoFinalized:1,videoHeld:0});
    expect(await database.select().from(sharedGpuSlots)).toHaveLength(0);
    expect((await database.select().from(sharedJobs))[0].state.status).toBe('completed');
    expect((await database.select().from(productContractUsage))[0]).toMatchObject({status:'settled',actualMinor:30n,actualProviderCostUsdMicros:30000n});
    expect(await recoverStudioVideoJobs(database)).toEqual({videoFinalized:0,videoHeld:0});
    // A different interrupted attempt can only be released by exact launcher proof.
    const next=await prepareStudioVideoPlan({...prepared.plan,operationKey:crypto.randomUUID()},historical);
    const nextToken=crypto.randomUUID();
    const [pending]=await database.insert(sharedJobs).values({...next.admission.scope,operation:next.admission.operation,
      idempotencyKey:next.admission.idempotencyKey,requestSha256:next.admission.requestSha256,inputs:next.inputs,
      state:{status:'reconcile',attempts:1,token:nextToken}}).returning();
    await database.insert(studioVideoPlans).values({jobId:pending.id,contractId:agreement.id,planSha256:next.planSha256,plan:next.plan,createdAt:historical});
    await database.insert(sharedGpuSlots).values({accelerator:'a100',jobId:pending.id,leaseToken:nextToken});
    const pendingKey=studioCapabilityRequestKey(projectId,'video:'+pending.id+':1');
    await database.insert(productContractUsage).values({contractId:agreement.id,requestKey:pendingKey,capability:'video-generation',
      reservedMinor:next.pricing.reserved,reservedProviderCostUsdMicros:next.pricing.providerReserved,pricingSnapshot:next.pricing.price});
    expect(await recoverStudioVideoNonDispatch(database,async()=>null)).toEqual({videoNonDispatchReleased:0});
    expect(await recoverStudioVideoNonDispatch(database,async()=>({attemptKey:key,requestSha256:'a'.repeat(64)}))).toEqual({videoNonDispatchReleased:0});
    expect(await database.select().from(sharedGpuSlots)).toHaveLength(1);
    expect(await recoverStudioVideoNonDispatch(database,async(_plan,_source,attemptKey)=>({attemptKey,requestSha256:'a'.repeat(64)}))).toEqual({videoNonDispatchReleased:1});
    expect(await recoverStudioVideoNonDispatch(database,async()=>{throw new Error('No duplicate lookup');})).toEqual({videoNonDispatchReleased:0});
    const [released]=await database.select().from(productContractUsage).where(eq(productContractUsage.requestKey,pendingKey));
    expect(released).toMatchObject({status:'released',actualMinor:0n,actualProviderCostUsdMicros:0n,
      providerReceipt:{kind:'launcher-not-dispatched-v1',attemptKey:pendingKey,requestSha256:'a'.repeat(64)}});
    expect(await database.select().from(sharedGpuSlots)).toHaveLength(0);
    const stopped=await prepareStudioVideoPlan({...prepared.plan,operationKey:crypto.randomUUID()},historical);
    const stoppedToken=crypto.randomUUID();
    const [failed]=await database.insert(sharedJobs).values({...stopped.admission.scope,operation:stopped.admission.operation,
      idempotencyKey:stopped.admission.idempotencyKey,requestSha256:stopped.admission.requestSha256,inputs:stopped.inputs,
      state:{status:'reconcile',attempts:1,token:stoppedToken}}).returning();
    await database.insert(studioVideoPlans).values({jobId:failed.id,contractId:agreement.id,planSha256:stopped.planSha256,plan:stopped.plan,createdAt:historical});
    await database.insert(sharedGpuSlots).values({accelerator:'a100',jobId:failed.id,leaseToken:stoppedToken});
    const stoppedKey=studioCapabilityRequestKey(projectId,'video:'+failed.id+':1');
    await database.insert(productContractUsage).values({contractId:agreement.id,requestKey:stoppedKey,capability:'video-generation',
      reservedMinor:stopped.pricing.reserved,reservedProviderCostUsdMicros:stopped.pricing.providerReserved,pricingSnapshot:stopped.pricing.price});
    expect(await recoverStudioVideoNonDispatch(database,async(_plan,_source,attemptKey)=>({attemptKey,requestSha256:'a'.repeat(64),
      terminal:{providerRequestId:'/subscriptions/11111111-1111-4111-8111-111111111111/resourceGroups/fixture/providers/Microsoft.App/jobs/fixture/executions/fixture-a',
        imageDigest:stopped.plan.policy.imageDigest,allocatedSeconds:150,allocationTerminated:true,outcome:'no-delivery',
        provenanceRef:'signed-terminal:'+'a'.repeat(64)}}))).toEqual({videoNonDispatchReleased:1});
    const [failureCost]=await database.select().from(productContractUsage).where(eq(productContractUsage.requestKey,stoppedKey));
    expect(failureCost).toMatchObject({status:'released',actualMinor:0n,actualProviderCostUsdMicros:150000n,
      providerReceipt:{kind:'launcher-terminated-no-delivery-v1'}});
    expect(await database.select().from(sharedGpuSlots)).toHaveLength(0);
  }finally{await fixture.client.close();}
});
