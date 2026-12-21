import type { Database } from '@/shared/db';
import { createAzureBlobArtifactContent } from '@/shared/infrastructure/azure-blob-artifact-content';
import { createPrivateArtifactContent } from '@/shared/infrastructure/private-artifact-content';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';

/** Separate server-owned identity; no Studio identity fallback or public URLs. */
export function createWorkspaceOriginalStorage(database:Database,fetcher:typeof fetch=fetch){
  const account=process.env.MKETY_WORKSPACE_ORIGINAL_BLOB_ACCOUNT;
  const container=process.env.MKETY_WORKSPACE_ORIGINAL_BLOB_CONTAINER;
  const clientId=process.env.MKETY_WORKSPACE_ORIGINAL_STORAGE_CLIENT_ID;
  if(!account||!container||!clientId||!(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(clientId)))throw new Error('Private original storage unavailable.');
  let credential:import('@azure/identity').ManagedIdentityCredential|undefined;
  async function getStorageToken(signal:AbortSignal){
    signal.throwIfAborted();
    if(!credential){const {ManagedIdentityCredential}=await import('@azure/identity');credential=new ManagedIdentityCredential({clientId});}
    const token=await credential.getToken('https://storage.azure.com/.default',{abortSignal:signal});
    signal.throwIfAborted();
    if(!token?.token)throw new Error('Private original storage unavailable.');
    return token.token;
  }
  const blob=createAzureBlobArtifactContent({account,container,getStorageToken,fetcher});
  const content=createPrivateArtifactContent({index:createPostgresArtifactIndex(database),stores:new Map([[blob.provider,blob]]),active:blob.provider});
  return {content,async prepare(signal:AbortSignal){
    const token=await getStorageToken(signal);
    const response=await fetcher('https://'+account+'.blob.core.windows.net/'+container+'?restype=container',{method:'HEAD',redirect:'error',signal,
      headers:{Authorization:'Bearer '+token,'x-ms-version':'2023-11-03','x-ms-date':new Date().toUTCString()}});
    await response.body?.cancel().catch(()=>{});
    if(response.status!==200||response.headers.has('x-ms-blob-public-access'))throw new Error('Private original storage unavailable.');
  }};
}
