'use server';

import { revalidatePath } from 'next/cache';

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { createAzureBlobRetention } from '@/shared/infrastructure/azure-blob-retention';
import { requirePermission } from '@/shared/lib/permissions';

import { createWorkspaceOriginalRetention } from './workspace-original-retention';

export async function reviewWorkspaceOriginalRetention(tenant:string,form:FormData){
  if(process.env.MKETY_WORKSPACE_ORIGINAL_RETENTION_ADMIN_ENABLED!=='true')throw new Error('Original retention review disabled.');
  await withRequestDatabase(async database=>{
    const actor=await requirePlatformControlAccess(tenant);
    await requirePermission(tenant,'platform:plans');
    const raw=form.get('review'),action=form.get('operation');
    if(typeof raw!=='string'||raw.length>6000)throw new Error('Original retention review unavailable.');
    const input=JSON.parse(raw);
    const retention=createWorkspaceOriginalRetention(database);
    if(action==='retire')await retention.retire(input,actor.userId);
    else if(action==='confirm')await retention.confirmPurge(input,actor.userId);
    else if(action==='delete'){
      if(process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_ENABLED!=='true')throw new Error('Original purge disabled.');
      const account=process.env.MKETY_WORKSPACE_ORIGINAL_BLOB_ACCOUNT,container=process.env.MKETY_WORKSPACE_ORIGINAL_BLOB_CONTAINER;
      const clientId=process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_CLIENT_ID;
      if(!account||!container||!clientId||clientId===process.env.MKETY_WORKSPACE_ORIGINAL_STORAGE_CLIENT_ID||!(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(clientId)))throw new Error('Dedicated purge identity unavailable.');
      const signal=AbortSignal.timeout(15000);
      const {ManagedIdentityCredential}=await import('@azure/identity');
      const identity=new ManagedIdentityCredential({clientId});
      const remove=createAzureBlobRetention({account,container,product:'ai-workspace',getStorageToken:async signal=>{
        const token=await identity.getToken('https://storage.azure.com/.default',{abortSignal:signal});
        if(!token?.token)throw new Error('Purge token unavailable.');
        return token.token;
      }});
      await retention.deleteExact(input,actor.userId,(artifact,review)=>remove(artifact,review,signal));
    }else throw new Error('Unknown retention action.');
  });
  revalidatePath('/ops/'+tenant+'/platform-control/ai-operations');
}
