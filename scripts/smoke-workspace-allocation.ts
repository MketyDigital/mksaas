import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createBuilderRevision } from '../src/features/projects/workspaces/ai/builder-revision';
import { exportBuilderZip } from '../src/features/projects/workspaces/ai/builder-export';
import { type AzureWorkspaceAllocationStore, type AzureWorkspaceSandboxTransport, createAzureWorkspaceSandboxAdapter } from '../src/shared/sandbox/azure-workspace-sandbox';
import { DEFAULT_SANDBOX_LIMITS, type SandboxRequest } from '../src/shared/sandbox/contracts';

const revision = await createBuilderRevision([{ path: 'index.html', content: '<h1>fixture</h1>' }]);
const bytes = await exportBuilderZip(revision, revision.sha256);
const scope = { product: 'ai-workspace' as const, tenantId: 'tenant', projectId: 'project', userId: 'user' };
const request: SandboxRequest = { sandboxId: 'job-a', scope,
  source: { revision: { product: scope.product, tenantId: scope.tenantId, projectId: scope.projectId,
    artifactId: 'artifact', revisionId: 'revision' }, storage: 'azure-blob', contentType: 'application/zip',
    byteLength: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }, limits: DEFAULT_SANDBOX_LIMITS };
const signal = new AbortController().signal;

function fixture(mode: 'normal' | 'preflight' | 'ambiguous' | 'late' | 'missing-fence' = 'normal') {
  let state: 'empty' | 'creating' | 'allocated' | 'revoking' | 'revoked' = 'empty';
  const events: string[] = [];
  const abort = new AbortController();
  const allocation: AzureWorkspaceAllocationStore = {
    async beginCreate() { assert.equal(state, 'empty'); events.push('fence'); state = 'creating'; },
    async recordCreated(_request, id) { assert.equal(state, 'creating'); assert.equal(id, 'native-a'); events.push('record'); state = 'allocated'; },
    async assertActive() { assert.equal(state, 'allocated'); },
    async beginRevoke() {
      if (state === 'creating') throw new Error('ambiguous');
      if (state === 'empty' || state === 'revoked') { state = 'revoked'; return { state: 'revoked' }; }
      state = 'revoking'; return { state: 'revoking', nativeId: 'native-a' };
    },
    async confirmDeleted(_request, id) { assert.equal(state, 'revoking'); assert.equal(id, 'native-a'); state = 'revoked'; events.push('confirmed'); },
  };
  const transport: AzureWorkspaceSandboxTransport = {
    async create(_input, _signal, fence) {
      events.push('policy');
      if (mode === 'preflight') throw new Error('policy rejected');
      if (mode === 'missing-fence') return { nativeId: 'native-a' };
      await fence(); events.push('native-create');
      if (mode === 'ambiguous') throw new Error('lost response');
      if (mode === 'late') abort.abort(new Error('cancelled'));
      return { nativeId: 'native-a' };
    },
    async inspectIsolation() { events.push('inspect'); return { nativeId: 'native-a', cpuMillicores: 1000,
      memoryMiB: 2048, idleSeconds: 120, deadlineAt: 601_000, approvedImage: true, denyAllEgress: true,
      noGuestIdentity: true, noGuestSecrets: true, noSharedMounts: true, noPublicIngress: true }; },
    async restore() { events.push('restore'); },
    async execute() { events.push('execute'); return { status: 'succeeded', output: 'ok', outputTruncated: false }; },
    async deletePermanently(id) { events.push('delete'); return { nativeId: id, deleted: true }; },
  };
  return { adapter: createAzureWorkspaceSandboxAdapter({ allocation, transport, now: () => 1000 }),
    events, abort, state: () => state };
}
let count = 0;
async function check(name: string, work: () => Promise<void>) { await work(); count++; console.log('PASS ' + name); }
await check('policy denial never opens native fence', async () => {
  const f = fixture('preflight'); await assert.rejects(f.adapter.create(request, signal), /policy rejected/);
  assert.deepEqual(f.events, ['policy']); await f.adapter.revoke(request, signal);
  assert.equal(f.state(), 'revoked'); assert.deepEqual(f.events, ['policy']);
});
await check('fence precedes native creation and exact restore', async () => {
  const f = fixture(); const handle = await f.adapter.create(request, signal);
  assert.deepEqual(f.events, ['policy', 'fence', 'native-create', 'record', 'inspect']);
  await f.adapter.restore(handle, bytes, request.limits, signal);
  assert.equal((await f.adapter.execute(handle, 'build', signal)).status, 'succeeded');
  await assert.rejects(f.adapter.execute(handle, 'build', signal), /task unavailable/);
  await f.adapter.destroy(handle, signal); await f.adapter.destroy(handle, signal);
  assert.deepEqual(f.events.slice(-4), ['restore', 'execute', 'delete', 'confirmed']);
});
await check('unfenced receipt rejected', async () => {
  const f = fixture('missing-fence'); await assert.rejects(f.adapter.create(request, signal), /fence was not committed/);
  assert.deepEqual(f.events, ['policy']);
});
await check('lost native response remains held', async () => {
  const f = fixture('ambiguous'); await assert.rejects(f.adapter.create(request, signal), /lost response/);
  await assert.rejects(f.adapter.revoke(request, signal), /ambiguous/);
  assert.equal(f.state(), 'creating'); assert.deepEqual(f.events, ['policy', 'fence', 'native-create']);
});
await check('late create recorded despite cancellation', async () => {
  const f = fixture('late'); await assert.rejects(f.adapter.create(request, f.abort.signal), /cancelled/);
  assert.deepEqual(f.events, ['policy', 'fence', 'native-create', 'record']);
  await f.adapter.revoke(request, signal); assert.equal(f.state(), 'revoked');
});
await check('tampered source rejected before provider restore', async () => {
  const f = fixture(); const handle = await f.adapter.create(request, signal);
  const bad = bytes.slice(); bad[40] ^= 1;
  await assert.rejects(f.adapter.restore(handle, bad, request.limits, signal));
  assert.ok(!f.events.includes('restore')); await f.adapter.destroy(handle, signal);
});
console.log('Passed ' + count + ' offline adapter checks; allocation and provider are synthetic fixtures.');
