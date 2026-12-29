/** @jest-environment node */
import { createHash } from 'node:crypto';

import { createJobConsumer } from '@/shared/infrastructure/job-consumer';

import { prepareStudioVideoPlan } from './studio-video-plan';
import { createStudioVideoWorker } from './studio-video-worker';

const uuid='11111111-1111-4111-8111-111111111111';
const scope={product:'studio',tenantId:uuid,projectId:uuid};
const policy={routeId:uuid,model:'LTX-2.5',codeRevision:'a'.repeat(40),imageDigest:'sha256:'+'b'.repeat(64),weightsManifestSha256:'c'.repeat(64),
  licenseEvidenceRef:'fixture-license',licenseExpiresAt:'2099-01-01T00:00:00Z',approvedBy:'fixture-ops',pipelineVersion:'v1',rateVersion:'r1',
  modes:['text'],maxDurationMs:10000,maxAllocatedSeconds:120,minorPerGpuSecond:'1',usdMicrosPerGpuSecond:'1000',minReplicas:0,maxReplicas:1,accelerator:'a100'};
async function fixture(){
  const prepared=await prepareStudioVideoPlan({contract:{tenantId:uuid,productKey:'studio',engagementId:uuid},contractId:uuid,termsSha256:'d'.repeat(64),
    requestedBy:'fixture-user',operationKey:uuid,reviewEvidenceRef:'fixture-review',policy,
    request:{scope,mode:'text',prompt:'Fixture',aspectRatio:'16:9',durationMs:5000}});
  const bytes=new TextEncoder().encode('0000ftypmock');
  const generate=jest.fn().mockResolvedValue({bytes,evidence:{imageDigest:policy.imageDigest,weightsManifestSha256:policy.weightsManifestSha256,codeRevision:policy.codeRevision,
    pipelineVersion:policy.pipelineVersion,providerRequestId:'fixture-run',allocatedSeconds:30,durationMs:5000,
    outputSha256:createHash('sha256').update(bytes).digest('hex'),provenanceRef:'fixture-proof'}});
  const ledger={reserve:jest.fn().mockResolvedValue({created:true}),recordCapabilityReceipt:jest.fn().mockResolvedValue(undefined),
    settleRecordedCapability:jest.fn().mockResolvedValue(undefined),settleUsage:jest.fn().mockResolvedValue(undefined)};
  const currentLease=jest.fn().mockResolvedValue(true);
  const authorize=jest.fn().mockResolvedValue(undefined);
  const store=jest.fn().mockResolvedValue(uuid);
  const review=jest.fn().mockResolvedValue({safety:'passed',provenance:'passed',reviewId:'fixture-review',requestSha256:'f'.repeat(64)});
  const prepareStorage=jest.fn().mockResolvedValue(undefined);
  const registration=createStudioVideoWorker({load:async()=>prepared,authorize,prepareStorage,currentLease,runner:{generate},review,store,ledger});
  const job={id:uuid,...scope,operation:prepared.admission.operation,idempotencyKey:prepared.admission.idempotencyKey,requestSha256:prepared.admission.requestSha256,
    transitionTimeMs:Date.now(),state:{status:'leased',attempts:1,token:'lease',expiresAt:Date.now()+60000}};
  const settle=jest.fn().mockResolvedValue({state:{status:'completed'}});
  const consume=createJobConsumer({claim:jest.fn().mockResolvedValue(job),settle,reserveGpu:jest.fn().mockResolvedValue('reserved')},new Map([['studio:studio-video-v1',registration]]));
  return {run:()=>consume({version:1,jobId:uuid},new AbortController().signal),generate,ledger,currentLease,authorize,prepareStorage,store,review,settle};
}
const old=process.env.MKETY_STUDIO_VIDEO_ENABLED;
beforeEach(()=>{process.env.MKETY_STUDIO_VIDEO_ENABLED='true';});
afterEach(()=>{if(old===undefined)delete process.env.MKETY_STUDIO_VIDEO_ENABLED;else process.env.MKETY_STUDIO_VIDEO_ENABLED=old;});
it('does not dispatch when disabled or a hold already exists',async()=>{
  const disabled=await fixture();
  delete process.env.MKETY_STUDIO_VIDEO_ENABLED;
  await disabled.run();
  expect(disabled.generate).not.toHaveBeenCalled();
  expect(disabled.ledger.reserve).not.toHaveBeenCalled();
  process.env.MKETY_STUDIO_VIDEO_ENABLED='true';
  const duplicate=await fixture();
  duplicate.ledger.reserve.mockResolvedValue({created:false});
  await duplicate.run();
  expect(duplicate.generate).not.toHaveBeenCalled();
  expect(duplicate.settle).toHaveBeenCalledWith(uuid,'lease','unknown');
});
it('releases only before dispatch and retains ambiguous provider work',async()=>{
  const revoked=await fixture();
  revoked.authorize.mockRejectedValue(new Error('Approval revoked'));
  await revoked.run();
  expect(revoked.ledger.reserve).not.toHaveBeenCalled();
  expect(revoked.generate).not.toHaveBeenCalled();
  expect(revoked.settle).toHaveBeenCalledWith(uuid,'lease','not-dispatched');
  const expired=await fixture();
  expired.currentLease.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expired.run();
  expect(expired.generate).not.toHaveBeenCalled();
  expect(expired.ledger.settleUsage).toHaveBeenCalledWith(expect.anything(),uuid,expect.any(String),{status:'not-dispatched'});
  const ambiguous=await fixture();
  ambiguous.generate.mockRejectedValue(new Error('Connection interrupted'));
  await ambiguous.run();
  expect(ambiguous.ledger.settleUsage).toHaveBeenCalledWith(expect.anything(),uuid,expect.any(String),{status:'unknown'});
  expect(ambiguous.settle).toHaveBeenCalledWith(uuid,'lease','unknown');
});
it('requires independent review before storage and settles a verified fixture receipt before completion',async()=>{
  const denied=await fixture();
  denied.review.mockRejectedValue(new Error('Review unavailable'));
  await denied.run();
  expect(denied.store).not.toHaveBeenCalled();
  expect(denied.settle).toHaveBeenCalledWith(uuid,'lease','unknown');
  const verified=await fixture();
  await verified.run();
  expect(verified.ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(verified.generate.mock.invocationCallOrder[0]);
  expect(verified.review.mock.invocationCallOrder[0]).toBeLessThan(verified.store.mock.invocationCallOrder[0]);
  expect(verified.ledger.recordCapabilityReceipt).toHaveBeenCalledWith(expect.anything(),uuid,expect.any(String),
    expect.objectContaining({videoReview:expect.objectContaining({reviewId:'fixture-review',provenanceRef:'fixture-proof',safety:'passed'}),usage:{status:'reported',units:[{meter:'allocated-gpu-seconds',quantity:'30'}]}}),[uuid]);
  expect(verified.ledger.settleRecordedCapability.mock.invocationCallOrder[0]).toBeLessThan(verified.settle.mock.invocationCallOrder[0]);
  expect(verified.settle).toHaveBeenCalledWith(uuid,'lease','completed');
});

it('probes storage once before paid work and does not dispatch if readiness fails',async()=>{
  const unavailable=await fixture();
  unavailable.prepareStorage.mockRejectedValue(new Error('Storage temporarily unavailable'));
  await unavailable.run();
  expect(unavailable.ledger.reserve).not.toHaveBeenCalled();
  expect(unavailable.generate).not.toHaveBeenCalled();
  expect(unavailable.settle).toHaveBeenCalledWith(uuid,'lease','not-dispatched');
  const healthy=await fixture();
  await healthy.run();
  expect(healthy.prepareStorage).toHaveBeenCalledTimes(1);
  expect(healthy.prepareStorage.mock.invocationCallOrder[0]).toBeLessThan(healthy.generate.mock.invocationCallOrder[0]);
  expect(healthy.authorize).toHaveBeenCalledWith(expect.anything(),expect.anything(),'dispatch');
  expect(healthy.settle).toHaveBeenCalledWith(uuid,'lease','completed');
});
