import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { z } from 'zod';

import { assertAzureStudioGrant, type StudioDirectUploadGrant } from '@/shared/infrastructure/studio-direct-upload';

import { createAzureStudioBlockTransport, type StudioDirectBlockTransport, uploadStudioDirect } from './studio-direct-block-upload';
import { buildStudioLargeMediaManifest } from './studio-large-media-manifest';

const checkpoint = z.strictObject({ key: z.uuid(), sessionId: z.uuid().optional(), completed: z.array(z.number().int().min(0).max(3749)).max(3750) });
const reservation = z.object({ id: z.uuid(), status: z.enum(['reserved', 'sealed', 'promoted']), artifactId: z.uuid().nullable() });
const receipt = z.object({ sessionId: z.uuid(), artifactId: z.uuid(), status: z.enum(['sealed', 'promoted']) });

/** No storage grant is persisted. A retry rehashes the selected file, reuses
 * only the exact scoped operation and asks the server for current authority. */
export async function uploadStudioVideo(input: {
  file: File;
  scope: { engagementId: string; contractId: string; projectId: string; resumeScope: string };
  signal: AbortSignal;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  onProgress: (message: string) => void;
  fetcher?: typeof fetch;
}) {
  const { file, scope, signal, storage, onProgress } = input;
  const fetcher = input.fetcher ?? fetch;
  const manifest = await buildStudioLargeMediaManifest(file, signal, (done, total) => onProgress('Checking video: ' + Math.floor(done / total * 100) + '%'));
  const key = 'mkety-studio-direct:' + bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([scope.resumeScope, scope.contractId, scope.projectId, manifest]))));
  let saved: z.infer<typeof checkpoint> = { key: crypto.randomUUID(), completed: [] };
  try {
    const raw = storage?.getItem(key);
    if (raw && raw.length <= 32_000) {
      const parsed = checkpoint.safeParse(JSON.parse(raw));
      if (parsed.success) saved = parsed.data;
    }
  } catch { /* Optional browser persistence. */ }
  const persist = () => { try { storage?.setItem(key, JSON.stringify(saved)); } catch { /* optional */ } };
  const target = { engagementId: scope.engagementId, contractId: scope.contractId, projectId: scope.projectId, operationKey: saved.key };
  async function command(action: Record<string, unknown>) {
    signal.throwIfAborted();
    const response = await fetcher('/api/studio/uploads/direct', { method: 'POST', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...target, ...action }) });
    if (!response.ok) throw new Error('Direct upload unavailable.');
    return response.json() as Promise<unknown>;
  }
  persist();
  const session = reservation.parse(await command({ action: 'reserve', manifest }));
  if (saved.sessionId !== session.id) saved.completed = [];
  saved.sessionId = session.id;
  persist();
  if (session.status !== 'reserved') {
    if (!session.artifactId) throw new Error('Upload receipt unavailable.');
    return { sessionId: session.id, artifactId: session.artifactId, status: session.status };
  }
  let active: StudioDirectUploadGrant | undefined;
  let pending: Promise<StudioDirectUploadGrant> | undefined;
  async function freshGrant() {
    if (active && Date.parse(active.expiresAt) > Date.now() + 60_000) return active;
    if (!pending) pending = (async () => {
      const grant = assertAzureStudioGrant(await command({ action: 'grant', sessionId: session.id }));
      if (grant.sessionId !== session.id) throw new Error('Upload grant mismatch.');
      active = grant;
      return grant;
    })().finally(() => { pending = undefined; });
    return pending;
  }
  const azure = createAzureStudioBlockTransport(fetcher);
  const transport: StudioDirectBlockTransport = {
    async stage(_grant, index, bytes, taskSignal) {
      const grant = await freshGrant();
      taskSignal.throwIfAborted();
      return azure.stage(grant, index, bytes, taskSignal);
    },
    async commit(_grant, count, taskSignal) {
      const grant = await freshGrant();
      taskSignal.throwIfAborted();
      return azure.commit(grant, count, taskSignal);
    },
  };
  const done = new Set(saved.completed);
  await uploadStudioDirect({ file, manifest, grant: await freshGrant(), signal, transport,
    completed: saved.completed, onBlock(index) {
      done.add(index);
      saved.completed = [...done];
      persist();
      onProgress('Uploading video: ' + done.size + ' / ' + manifest.chunkSha256.length + ' blocks');
    } });
  const sealed = receipt.parse(await command({ action: 'seal', sessionId: session.id }));
  if (sealed.sessionId !== session.id) throw new Error('Upload receipt mismatch.');
  // Keep the operation identity so a lost response or reload cannot duplicate the claim.
  return sealed;
}
