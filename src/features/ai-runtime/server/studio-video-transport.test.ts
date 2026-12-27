/** @jest-environment node */
import { createHash } from 'node:crypto';

import { prepareStudioVideoPlan } from './studio-video-plan';
import { createStudioVideoNonDispatchLookup, createStudioVideoTransport } from './studio-video-transport';

const uuid='11111111-1111-4111-8111-111111111111';
const key='capability:'+'d'.repeat(64);
const launcher={origin:'https://launcher.fixture.azurecontainerapps.io',secret:'a'.repeat(40)};
const reviewer={origin:'https://reviewer.fixture.azurecontainerapps.io',secret:'b'.repeat(40)};
const json=(value:unknown,status=200)=>Response.json(value,{status});
async function fixture(){
  const policy={routeId:uuid,model:'LTX-2.5',codeRevision:'a'.repeat(40),imageDigest:'sha256:'+'b'.repeat(64),weightsManifestSha256:'c'.repeat(64),
    licenseEvidenceRef:'fixture',licenseExpiresAt:'2099-01-01T00:00:00Z',approvedBy:'ops',pipelineVersion:'v1',rateVersion:'r1',
    modes:['text'],maxDurationMs:10000,maxAllocatedSeconds:120,minorPerGpuSecond:'1',usdMicrosPerGpuSecond:'1000',minReplicas:0,maxReplicas:1,accelerator:'a100'};
  const {plan}=await prepareStudioVideoPlan({contract:{tenantId:uuid,productKey:'studio',engagementId:uuid},contractId:uuid,termsSha256:'d'.repeat(64),
    requestedBy:'owner',operationKey:uuid,reviewEvidenceRef:'review',policy,request:{scope:{product:'studio',tenantId:uuid,projectId:uuid},mode:'text',prompt:'Fixture',aspectRatio:'16:9',durationMs:5000}});
  const bytes=new TextEncoder().encode('0000ftypmock');
  const evidence={imageDigest:policy.imageDigest,weightsManifestSha256:policy.weightsManifestSha256,codeRevision:policy.codeRevision,pipelineVersion:policy.pipelineVersion,
    providerRequestId:'job1',allocatedSeconds:45,durationMs:5000,outputSha256:createHash('sha256').update(bytes).digest('hex'),provenanceRef:'independent-evidence'};
  let requestSha256='';
  const fetcher=jest.fn<Promise<Response>,Parameters<typeof fetch>>();
  const readSource=jest.fn();
  const transport=createStudioVideoTransport({launcher,reviewer,readSource,fetcher,waitFor:async()=>{}});
  const ack=()=>({attemptKey:key,requestSha256,status:'accepted'});
  const complete=()=>({attemptKey:key,requestSha256,status:'completed',evidence});
  fetcher.mockImplementation(async(input,init)=>{
    const url=String(input);
    if(url===launcher.origin+'/v1/attempts'){
      requestSha256=new Headers(init?.headers).get('x-mkety-request-sha256')!;
      return json(ack(),202);
    }
    if(url.endsWith('/output'))return new Response(bytes,{headers:{'Content-Type':'video/mp4'}});
    if(url===reviewer.origin+'/v1/reviews')return json({requestSha256:new Headers(init?.headers).get('x-mkety-request-sha256'),
      outputSha256:evidence.outputSha256,reviewId:'review-1',safety:'passed',provenance:'passed'});
    return json(complete());
  });
  return {transport,fetcher,plan,bytes,evidence,complete,readSource};
}
it('submits once, polls exact attempt, checks bytes, then uses separate reviewer credentials',async()=>{
  const {transport,fetcher,plan,readSource}=await fixture();
  const signal=new AbortController().signal;
  const result=await transport.generate(plan,undefined,key,signal);
  expect(result.evidence.allocatedSeconds).toBe(45);
  expect(await transport.review(plan,result,undefined,signal)).toMatchObject({safety:'passed',provenance:'passed'});
  expect(fetcher.mock.calls.filter(([,init])=>init?.method==='POST')).toHaveLength(2);
  expect(fetcher.mock.calls[0][1]).toMatchObject({redirect:'error',headers:{Authorization:'Bearer '+launcher.secret}});
  expect(fetcher.mock.calls.at(-1)?.[1]).toMatchObject({redirect:'error',headers:{Authorization:'Bearer '+reviewer.secret}});
  expect(readSource).not.toHaveBeenCalled();
});
it('never repeats uncertain dispatch or accepts mismatched attempt or output',async()=>{
  const lost=await fixture();
  lost.fetcher.mockRejectedValueOnce(new Error('lost response'));
  await expect(lost.transport.generate(lost.plan,undefined,key,new AbortController().signal)).rejects.toThrow();
  expect(lost.fetcher).toHaveBeenCalledTimes(1);
  const wrong=await fixture();
  const impl=wrong.fetcher.getMockImplementation()!;
  wrong.fetcher.mockImplementation(async(input,init)=>String(input).endsWith('/v1/attempts')?impl(input,init):json({...wrong.complete(),attemptKey:'capability:'+'f'.repeat(64)}));
  await expect(wrong.transport.generate(wrong.plan,undefined,key,new AbortController().signal)).rejects.toThrow();
  expect(wrong.fetcher).toHaveBeenCalledTimes(2);
  const tampered=await fixture();
  const original=tampered.fetcher.getMockImplementation()!;
  tampered.fetcher.mockImplementation(async(input,init)=>String(input).endsWith('/output')?new Response(new TextEncoder().encode('0000ftypfake'),{headers:{'Content-Type':'video/mp4'}}):original(input,init));
  await expect(tampered.transport.generate(tampered.plan,undefined,key,new AbortController().signal)).rejects.toThrow('checksum');
  expect(tampered.fetcher).toHaveBeenCalledTimes(3);
});
it('refuses a shared service or secret for independent review',()=>{
  expect(()=>createStudioVideoTransport({launcher,reviewer:launcher,readSource:jest.fn()})).toThrow();
  expect(()=>createStudioVideoTransport({launcher,reviewer:{...reviewer,secret:launcher.secret},readSource:jest.fn()})).toThrow();
});

it('requests cancellation only for the exact submitted attempt after worker abort',async()=>{
  const {transport,fetcher,plan}=await fixture();
  const original=fetcher.getMockImplementation()!;
  const abort=new AbortController();
  let digest='';
  fetcher.mockImplementation(async(input,init)=>{
    if(String(input)===launcher.origin+'/v1/attempts'){
      digest=new Headers(init?.headers).get('x-mkety-request-sha256')!;
      const ack=await original(input,init);
      abort.abort();
      return ack;
    }
    if(String(input).endsWith('/cancel')){
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('x-mkety-request-sha256')).toBe(digest);
      expect(init?.signal?.aborted).toBe(false);
      return json({status:'cancellation-requested'},202);
    }
    throw new Error('Unexpected provider operation.');
  });
  await expect(transport.generate(plan,undefined,key,abort.signal)).rejects.toThrow();
  expect(fetcher.mock.calls.map(([url])=>String(url))).toEqual([
    launcher.origin+'/v1/attempts',launcher.origin+'/v1/attempts/'+encodeURIComponent(key)+'/cancel',
  ]);
});

it('only accepts an exact authenticated durable non-dispatch receipt and never submits work during recovery',async()=>{
  const {transport,fetcher,plan}=await fixture();
  const signal=new AbortController().signal;
  await transport.generate(plan,undefined,key,signal);
  const requestSha256=new Headers(fetcher.mock.calls[0][1]?.headers).get('x-mkety-request-sha256')!;
  fetcher.mockClear();
  const lookup=createStudioVideoNonDispatchLookup({launcher,fetcher});
  const proof={attemptKey:key,requestSha256,status:'not-dispatched'};
  fetcher.mockResolvedValueOnce(json({...proof,requestSha256:'0'.repeat(64)}));
  expect(await lookup(plan,undefined,key,signal)).toBeNull();
  fetcher.mockResolvedValueOnce(json({...proof,status:'unknown'}));
  expect(await lookup(plan,undefined,key,signal)).toBeNull();
  fetcher.mockResolvedValueOnce(json({},404));
  expect(await lookup(plan,undefined,key,signal)).toBeNull();
  fetcher.mockResolvedValueOnce(json(proof));
  expect(await lookup(plan,undefined,key,signal)).toEqual({attemptKey:key,requestSha256});
  for(const [url,init] of fetcher.mock.calls){
    expect(url).toBe(launcher.origin+'/v1/attempts/'+encodeURIComponent(key));
    expect(init).toMatchObject({method:'GET',redirect:'error',headers:{Authorization:'Bearer '+launcher.secret}});
  }
});

it('accepts signed terminal evidence only under its separate recovery opt-in',async()=>{
  const {transport,fetcher,plan}=await fixture();
  const signal=new AbortController().signal;
  await transport.generate(plan,undefined,key,signal);
  const requestSha256=new Headers(fetcher.mock.calls[0][1]?.headers).get('x-mkety-request-sha256')!;
  const evidence={providerRequestId:'/subscriptions/11111111-1111-4111-8111-111111111111/resourceGroups/fixture/providers/Microsoft.App/jobs/fixture/executions/fixture-a',
    imageDigest:plan.policy.imageDigest,allocatedSeconds:150,allocationTerminated:true,outcome:'no-delivery',
    provenanceRef:'signed-terminal:'+'a'.repeat(64)};
  const reply={attemptKey:key,requestSha256,status:'terminated',evidence};
  fetcher.mockResolvedValueOnce(json(reply));
  expect(await createStudioVideoNonDispatchLookup({launcher,fetcher})(plan,undefined,key,signal)).toBeNull();
  fetcher.mockResolvedValueOnce(json(reply));
  expect(await createStudioVideoNonDispatchLookup({launcher,fetcher,allowTerminal:true})(plan,undefined,key,signal)).toEqual({attemptKey:key,requestSha256,terminal:evidence});
});

it('recovers existing reviewed-output candidates with GET only and no generation replay',async()=>{
  const {transport,fetcher,plan,evidence,bytes}=await fixture();
  const signal=new AbortController().signal;
  await transport.generate(plan,undefined,key,signal);
  fetcher.mockClear();
  expect(await transport.retrieveCompleted(plan,undefined,key,signal)).toEqual({bytes,evidence});
  expect(fetcher.mock.calls.map(([url,init])=>[url,init?.method])).toEqual([
    [launcher.origin+'/v1/attempts/'+encodeURIComponent(key),'GET'],
    [launcher.origin+'/v1/attempts/'+encodeURIComponent(key)+'/output','GET'],
  ]);
});
