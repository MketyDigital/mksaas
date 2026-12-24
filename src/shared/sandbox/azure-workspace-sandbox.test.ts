/** @jest-environment node */

import { createBuilderRevision } from '@/features/projects/workspaces/ai/builder-revision';
import { exportBuilderZip } from '@/features/projects/workspaces/ai/builder-export';

import {
  type AzureWorkspaceAllocationStore, type AzureWorkspaceSandboxTransport, createAzureWorkspaceSandboxAdapter,
} from './azure-workspace-sandbox';
import { DEFAULT_SANDBOX_LIMITS, type SandboxRequest } from './contracts';

async function setup() {
  const revision = await createBuilderRevision([{ path: 'index.html', content: '<html><body>Fixture</body></html>' }]);
  const bytes = await exportBuilderZip(revision, revision.sha256);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const scope = { product: 'ai-workspace' as const, tenantId: 'tenant-a', projectId: 'project-a', userId: 'user-a' };
  const request: SandboxRequest = {
    sandboxId: 'job-a', scope,
    source: { revision: { product: scope.product, tenantId: scope.tenantId, projectId: scope.projectId,
      artifactId: 'source-a', revisionId: 'revision-a' }, storage: 'azure-blob', sha256,
      byteLength: bytes.byteLength, contentType: 'application/zip' },
    limits: { ...DEFAULT_SANDBOX_LIMITS },
  };
  const allocation: jest.Mocked<AzureWorkspaceAllocationStore> = {
    beginCreate: jest.fn().mockResolvedValue(undefined),
    recordCreated: jest.fn().mockResolvedValue(undefined),
    assertActive: jest.fn().mockResolvedValue(undefined),
    beginRevoke: jest.fn().mockResolvedValue({ state: 'revoking', nativeId: 'native-a' }),
    confirmDeleted: jest.fn().mockResolvedValue(undefined),
  };
  const isolation = {
    nativeId: 'native-a', cpuMillicores: 1000, memoryMiB: 2048, idleSeconds: 120, deadlineAt: 601_000,
    approvedImage: true, denyAllEgress: true, noGuestIdentity: true, noGuestSecrets: true,
    noSharedMounts: true, noPublicIngress: true,
  };
  const transport: jest.Mocked<AzureWorkspaceSandboxTransport> = {
    create: jest.fn(async (_input, _signal, fence) => {
      await fence();
      return { nativeId: 'native-a' };
    }),
    inspectIsolation: jest.fn().mockResolvedValue(isolation),
    restore: jest.fn().mockResolvedValue(undefined),
    execute: jest.fn().mockResolvedValue({ status: 'succeeded', output: 'built', outputTruncated: false }),
    deletePermanently: jest.fn().mockResolvedValue({ nativeId: 'native-a', deleted: true }),
  };
  const adapter = createAzureWorkspaceSandboxAdapter({ allocation, transport, now: () => 1_000 });
  return { adapter, request, bytes, allocation, transport, isolation, signal: new AbortController().signal };
}

describe('Azure CPU sandbox adapter (offline transport contract)', () => {
  it('journals before create, restores verified bytes, checks the lease and confirms exact deletion', async () => {
    const { adapter, request, bytes, allocation, transport, signal } = await setup();
    const handle = await adapter.create(request, signal);
    expect(allocation.beginCreate).toHaveBeenCalledTimes(1);
    expect(transport.create).toHaveBeenCalledWith({
      jobId: request.sandboxId, cpuMillicores: 1000, memoryMiB: 2048, idleSeconds: 120, deadlineAt: 601_000,
    }, signal, expect.any(Function));
    expect(allocation.recordCreated.mock.invocationCallOrder[0]).toBeLessThan(transport.inspectIsolation.mock.invocationCallOrder[0]);
    await adapter.restore(handle, bytes, request.limits, signal);
    await expect(adapter.execute(handle, 'build', signal)).resolves.toMatchObject({ status: 'succeeded', output: 'built' });
    expect(allocation.assertActive).toHaveBeenCalledWith(request, 'native-a');
    await expect(adapter.execute(handle, 'build', signal)).rejects.toThrow('task unavailable');
    expect(transport.execute).toHaveBeenCalledTimes(1);
    await expect(adapter.preview(handle, 3000, signal)).rejects.toThrow('preview is unavailable');
    await adapter.destroy(handle, signal);
    await adapter.destroy(handle, signal);
    expect(transport.deletePermanently).toHaveBeenCalledTimes(1);
    expect(allocation.confirmDeleted).toHaveBeenCalledWith(request, 'native-a');
  });

  it.each(['approvedImage', 'denyAllEgress', 'noGuestIdentity', 'noGuestSecrets', 'noSharedMounts', 'noPublicIngress'] as const)(
    'rejects missing %s before restoring or running source',
    async (key) => {
      const { adapter, request, allocation, transport, isolation, signal } = await setup();
      transport.inspectIsolation.mockResolvedValue({ ...isolation, [key]: false });
      await expect(adapter.create(request, signal)).rejects.toThrow('isolation not confirmed');
      expect(allocation.recordCreated).toHaveBeenCalledWith(request, 'native-a');
      expect(transport.restore).not.toHaveBeenCalled();
      expect(transport.execute).not.toHaveBeenCalled();
      await adapter.revoke(request, signal);
      expect(allocation.confirmDeleted).toHaveBeenCalledWith(request, 'native-a');
    },
  );

  it('keeps the late native create ID when cancellation races the response', async () => {
    const { adapter, request, allocation, transport } = await setup();
    const abort = new AbortController();
    transport.create.mockImplementation(async (_input, _signal, fence) => {
      await fence();
      abort.abort(new Error('cancelled'));
      return { nativeId: 'native-a' };
    });
    await expect(adapter.create(request, abort.signal)).rejects.toThrow('cancelled');
    expect(allocation.recordCreated).toHaveBeenCalledWith(request, 'native-a');
    expect(transport.inspectIsolation).not.toHaveBeenCalled();
  });

  it('does not create when the durable fence rejects or retry an ambiguous native response', async () => {
    const { adapter, request, allocation, transport, signal } = await setup();
    allocation.beginCreate.mockRejectedValueOnce(new Error('fenced'));
    await expect(adapter.create(request, signal)).rejects.toThrow('fenced');
    expect(allocation.recordCreated).not.toHaveBeenCalled();
    transport.create.mockImplementationOnce(async (_input, _signal, fence) => { await fence(); throw new Error('lost response'); });
    await expect(adapter.create(request, signal)).rejects.toThrow('lost response');
    expect(transport.create).toHaveBeenCalledTimes(2);
    allocation.beginRevoke.mockRejectedValueOnce(new Error('ambiguous'));
    await expect(adapter.revoke(request, signal)).rejects.toThrow('ambiguous');
    expect(transport.deletePermanently).not.toHaveBeenCalled();
  });

  it('does not open the native fence if preflight rejects', async () => {
    const { adapter, request, allocation, transport, signal } = await setup();
    transport.create.mockRejectedValueOnce(new Error('unreviewed policy'));
    await expect(adapter.create(request, signal)).rejects.toThrow('unreviewed policy');
    expect(allocation.beginCreate).not.toHaveBeenCalled();
    expect(allocation.recordCreated).not.toHaveBeenCalled();
    transport.create.mockResolvedValueOnce({ nativeId: 'native-a' });
    await expect(adapter.create(request, signal)).rejects.toThrow('fence was not committed');
  });

  it('rejects tampered source, foreign handles and a lease revoked before execution', async () => {
    const { adapter, request, bytes, allocation, transport, signal } = await setup();
    const handle = await adapter.create(request, signal);
    const changed = bytes.slice();
    changed[0] ^= 1;
    await expect(adapter.restore(handle, changed, request.limits, signal)).rejects.toThrow();
    expect(transport.restore).not.toHaveBeenCalled();
    await expect(adapter.restore({ ...handle }, bytes, request.limits, signal)).rejects.toThrow('handle unavailable');
    await adapter.restore(handle, bytes, request.limits, signal);
    allocation.assertActive.mockRejectedValueOnce(new Error('lease revoked'));
    await expect(adapter.execute(handle, 'test', signal)).rejects.toThrow('lease revoked');
    expect(transport.execute).not.toHaveBeenCalled();
  });

  it('does not accept a deletion response for another native ID or a label miss', async () => {
    const { adapter, request, allocation, transport, signal } = await setup();
    transport.deletePermanently.mockResolvedValueOnce({ nativeId: 'other', deleted: true });
    await expect(adapter.revoke(request, signal)).rejects.toThrow('deletion was not confirmed');
    expect(allocation.confirmDeleted).not.toHaveBeenCalled();
    allocation.beginRevoke.mockResolvedValueOnce({ state: 'revoked' });
    await adapter.revoke(request, signal);
    expect(transport.deletePermanently).toHaveBeenCalledTimes(1);
  });
});
