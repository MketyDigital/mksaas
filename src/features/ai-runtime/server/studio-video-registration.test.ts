/** @jest-environment node */
import { eq } from 'drizzle-orm';

import { sharedGpuSlots, sharedJobs } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioVideoWorkerRegistration, currentStudioVideoLease } from './studio-video-registration';

it('requires the current Studio lease and exact A100 slot',async()=>{
  const fixture=await enterprisePostgres([sharedGpuSlots,sharedJobs]);
  try{
    const {database}=fixture;
    const tenantId=crypto.randomUUID(),projectId=crypto.randomUUID(),token=crypto.randomUUID();
    const expiry=new Date(Date.now()+60000);
    const [job]=await database.insert(sharedJobs).values({tenantId,projectId,product:'studio',operation:'studio-video-v1',
      idempotencyKey:'video-fixture',requestSha256:'a'.repeat(64),state:{status:'leased',attempts:1,token,expiresAt:expiry.getTime()},leaseUntil:expiry}).returning();
    expect(await currentStudioVideoLease(database,job.id,token)).toBe(false);
    await database.insert(sharedGpuSlots).values({accelerator:'a100',jobId:job.id,leaseToken:token});
    expect(await currentStudioVideoLease(database,job.id,token)).toBe(true);
    expect(await currentStudioVideoLease(database,job.id,crypto.randomUUID())).toBe(false);
    await database.update(sharedJobs).set({leaseUntil:new Date(Date.now()-1000)}).where(eq(sharedJobs.id,job.id));
    expect(await currentStudioVideoLease(database,job.id,token)).toBe(false);
  }finally{await fixture.client.close();}
});
it('never registers disabled or unaccepted runtime',()=>{
  const old=process.env.MKETY_STUDIO_VIDEO_WORKER_ENABLED,oldVideo=process.env.MKETY_STUDIO_VIDEO_ENABLED,oldImage=process.env.MKETY_STUDIO_VIDEO_ACCEPTED_IMAGE_DIGEST;
  try{
    delete process.env.MKETY_STUDIO_VIDEO_WORKER_ENABLED;
    process.env.MKETY_STUDIO_VIDEO_ENABLED='true';
    const database={} as Parameters<typeof createStudioVideoWorkerRegistration>[0];
    const fetcher=jest.fn();
    expect(createStudioVideoWorkerRegistration(database,fetcher)).toBeNull();
    process.env.MKETY_STUDIO_VIDEO_WORKER_ENABLED='true';
    delete process.env.MKETY_STUDIO_VIDEO_ACCEPTED_IMAGE_DIGEST;
    expect(()=>createStudioVideoWorkerRegistration(database,fetcher)).toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  }finally{
    if(old===undefined)delete process.env.MKETY_STUDIO_VIDEO_WORKER_ENABLED;else process.env.MKETY_STUDIO_VIDEO_WORKER_ENABLED=old;
    if(oldVideo===undefined)delete process.env.MKETY_STUDIO_VIDEO_ENABLED;else process.env.MKETY_STUDIO_VIDEO_ENABLED=oldVideo;
    if(oldImage===undefined)delete process.env.MKETY_STUDIO_VIDEO_ACCEPTED_IMAGE_DIGEST;else process.env.MKETY_STUDIO_VIDEO_ACCEPTED_IMAGE_DIGEST=oldImage;
  }
});
