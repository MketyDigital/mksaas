/** @jest-environment node */
import { prepareStudioVideoPlan } from './studio-video-plan';

const uuid='11111111-1111-4111-8111-111111111111';
const scope={product:'studio',tenantId:uuid,projectId:uuid};
const policy={routeId:uuid,model:'LTX-2.5',codeRevision:'a'.repeat(40),imageDigest:'sha256:'+'b'.repeat(64),weightsManifestSha256:'c'.repeat(64),
  licenseEvidenceRef:'fixture-license',licenseExpiresAt:'2027-01-01T00:00:00Z',approvedBy:'fixture-ops',pipelineVersion:'v1',rateVersion:'r1',
  modes:['text','image','audio','video'],maxDurationMs:10000,maxAllocatedSeconds:120,minorPerGpuSecond:'1',usdMicrosPerGpuSecond:'1000',minReplicas:0,maxReplicas:1,accelerator:'a100'};
const base={contract:{tenantId:uuid,productKey:'studio',engagementId:uuid},contractId:uuid,termsSha256:'d'.repeat(64),
  requestedBy:'fixture-user',operationKey:uuid,reviewEvidenceRef:'fixture-review',policy};
const source={artifactId:uuid,revisionId:uuid,sha256:'e'.repeat(64),rightsDecisionId:uuid};
const now=new Date('2026-12-20');
it('plans all four modes, pins cost and immutable inputs, and rejects unapproved capacity',async()=>{
  for(const mode of ['text','image','audio','video']){
    const request={scope,mode,prompt:'Fixture',aspectRatio:'16:9',...(mode==='video'?{sourceDurationMs:5000,source}:{durationMs:5000,...(mode==='text'?{}:{source})})};
    const value=await prepareStudioVideoPlan({...base,request},now);
    expect(value.inputs.artifacts).toHaveLength(mode==='text'?0:1);
    expect(value.pricing.reserved).toBe(120n);
    expect(value.pricing.providerReserved).toBe(120000n);
    await expect(prepareStudioVideoPlan({...base,request,policy:{...policy,maxReplicas:2}},now)).rejects.toThrow();
    await expect(prepareStudioVideoPlan({...base,request,policy:{...policy,licenseExpiresAt:'2026-01-01T00:00:00Z'}},now)).rejects.toThrow();
  }
});
