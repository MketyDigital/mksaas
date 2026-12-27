import { STUDIO_UPLOAD_BLOCK_BYTES, type StudioUploadManifest } from '@/shared/infrastructure/studio-upload-manifest';

export type StudioUploadProgress = { manifest?: StudioUploadManifest; nextBlock: number };
async function sha(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('');
}
async function manifestFor(file: File): Promise<StudioUploadManifest> {
  const fullHash = await sha(await file.arrayBuffer());
  const chunkSha256: string[] = [];
  for (let offset = 0; offset < file.size; offset += STUDIO_UPLOAD_BLOCK_BYTES) {
    chunkSha256.push(await sha(await file.slice(offset, offset + STUDIO_UPLOAD_BLOCK_BYTES).arrayBuffer()));
  }
  return { byteLength: file.size, sha256: fullHash, chunkSha256 };
}

/** Resume in the current tab with the same File and operation key. No bearer
 * grants, browser storage of secrets or automatic retry of an unknown commit. */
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
