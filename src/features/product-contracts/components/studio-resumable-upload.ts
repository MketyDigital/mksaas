import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

import { STUDIO_UPLOAD_BLOCK_BYTES, type StudioUploadManifest } from '@/shared/infrastructure/studio-upload-manifest';

export type StudioUploadProgress = { manifest?: StudioUploadManifest; nextBlock: number };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const RETRY_AGE_MS = 24 * 60 * 60 * 1000;
async function sha(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('');
}
export async function manifestFor(file: File): Promise<StudioUploadManifest> {
  const fullHash = sha256.create();
  const chunkSha256: string[] = [];
  for (let offset = 0; offset < file.size; offset += STUDIO_UPLOAD_BLOCK_BYTES) {
    const bytes = await file.slice(offset, offset + STUDIO_UPLOAD_BLOCK_BYTES).arrayBuffer();
    fullHash.update(new Uint8Array(bytes));
    chunkSha256.push(await sha(bytes));
  }
  return { byteLength: file.size, sha256: bytesToHex(fullHash.digest()), chunkSha256 };
}

/** Local retry cursor only; the server still binds every operation to the
 * authenticated user, agreement, exact manifest and current authorization. */
export async function persistentStudioUpload(file:File,scope:string,projectId:string,storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>|undefined,now=Date.now()){
  if(!/^[a-f0-9]{64}$/.test(scope)||!uuid.test(projectId))throw new Error('Upload resume scope unavailable.');
  const manifest=await manifestFor(file);
  const fingerprint=await sha(new TextEncoder().encode(JSON.stringify([file.type,manifest])).buffer);
  const storageKey='mkety-studio-upload-v1:'+await sha(new TextEncoder().encode(JSON.stringify([scope,projectId])).buffer);
  let key=crypto.randomUUID() as string;
  let createdAt=now;
  const progress:StudioUploadProgress={manifest,nextBlock:0};
  try{
    const raw=storage?.getItem(storageKey);
    if(raw&&raw.length<=384){
      const value=JSON.parse(raw) as {key?:string;fingerprint?:string;nextBlock?:number;createdAt?:number};
      if(value.fingerprint===fingerprint&&typeof value.key==='string'&&uuid.test(value.key)&&Number.isInteger(value.nextBlock)&&
        value.nextBlock!>=0&&value.nextBlock!<=manifest.chunkSha256.length&&typeof value.createdAt==='number'&&
        value.createdAt<=now&&now-value.createdAt<=RETRY_AGE_MS){
        key=value.key;createdAt=value.createdAt;progress.nextBlock=value.nextBlock!;
      }
    }
  }catch{/* Unavailable browser storage falls back to the current-tab cursor. */}
  const record=()=>JSON.stringify({key,fingerprint,nextBlock:progress.nextBlock,createdAt});
  const save=()=>{try{const value=storage?.getItem(storageKey);if(value&&JSON.parse(value).key===key)storage?.setItem(storageKey,record());}catch{/* optional local cursor */}};
  const clear=()=>{try{const value=storage?.getItem(storageKey);if(value&&JSON.parse(value).key===key)storage?.removeItem(storageKey);}catch{/* optional local cursor */}};
  try{storage?.setItem(storageKey,record());}catch{/* optional local cursor */}
  return {key,progress,save,clear};
}

/** Resume only the exact manifest. No bearer grants, stored file bytes,
 * automatic dispatch, or automatic retry of an unknown commit. */
export async function uploadStudioResumable(file: File, headers: Record<string,string>, progress: StudioUploadProgress,
  onProgress: (done: number, total: number) => void, fetcher: typeof fetch = fetch) {
  progress.manifest ??= await manifestFor(file);
  const manifest = progress.manifest;
  const common = { ...headers, 'x-studio-content-type': file.type, 'x-studio-upload-manifest': JSON.stringify(manifest) };
  const total = manifest.chunkSha256.length;
  while (progress.nextBlock < total) {
    const index = progress.nextBlock;
    const response = await fetcher('/api/studio/uploads/resumable', { method: 'POST',
      headers: { ...common, 'x-studio-upload-step': String(index) },
      body: file.slice(index * STUDIO_UPLOAD_BLOCK_BYTES, (index + 1) * STUDIO_UPLOAD_BLOCK_BYTES) });
    if (!response.ok) throw new Error('Upload block unavailable.');
    const receipt = await response.json() as { status?: string; index?: number; artifactId?: string };
    if (receipt.status === 'awaiting-rights-review' && receipt.artifactId) return { artifactId: receipt.artifactId };
    if (receipt.status !== 'block-accepted' || receipt.index !== index) throw new Error('Upload block receipt unavailable.');
    progress.nextBlock++;
    onProgress(progress.nextBlock, total);
  }
  try {
    const response = await fetcher('/api/studio/uploads/resumable', { method: 'POST', headers: { ...common, 'x-studio-upload-step': 'commit' } });
    if (!response.ok) throw new Error('Upload commit unavailable.');
    const receipt = await response.json() as { artifactId?: string; status?: string };
    if (!receipt.artifactId || receipt.status !== 'awaiting-rights-review') throw new Error('Upload receipt unavailable.');
    return { artifactId: receipt.artifactId };
  } catch (error) {
    // A stale/uncommitted block list may have expired. A manual retry restages
    // the same immutable blocks; if commit actually succeeded the server
    // verifies the existing artifact instead of overwriting it.
    progress.nextBlock = 0;
    throw error;
  }
}
