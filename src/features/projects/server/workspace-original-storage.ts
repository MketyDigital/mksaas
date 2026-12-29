import type { Database } from '@/shared/db';
import { createAzureBlobArtifactContent } from '@/shared/infrastructure/azure-blob-artifact-content';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import { createPrivateArtifactContent } from '@/shared/infrastructure/private-artifact-content';

/** Separate server-owned identity; no Studio identity fallback or public URLs. */
export function createWorkspaceOriginalStorage(database:Database,fetcher:typeof fetch=fetch){
  const account=process.env.MKETY_WORKSPACE_ORIGINAL_BLOB_ACCOUNT;
  const container=process.env.MKETY_WORKSPACE_ORIGINAL_BLOB_CONTAINER;
  if(!account||!container)throw new Error('Private original storage unavailable.');
  const getStorageToken=createAzureStorageTokenSource('MKETY_WORKSPACE_ORIGINAL_STORAGE',fetcher,true);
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
