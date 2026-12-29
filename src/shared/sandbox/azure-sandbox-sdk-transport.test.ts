/** @jest-environment node */
import { createBuilderRevision } from '@/features/projects/workspaces/ai/builder-revision';
import { exportBuilderZip } from '@/features/projects/workspaces/ai/builder-export';

import { type AzureSandboxControlEvidence, type AzureSandboxSdkClient, createAzureSandboxSdkTransport } from './azure-sandbox-sdk-transport';
import { DEFAULT_SANDBOX_LIMITS } from './contracts';

function fixture() {
  const model = { id: 'native-a', state: 'Running' };
  const isolation = {
    nativeId: model.id, cpuMillicores: 1000, memoryMiB: 2048, idleSeconds: 120,
    deadlineAt: 601_000, approvedImage: true, denyAllEgress: true, noGuestIdentity: true,
    noGuestSecrets: true, noSharedMounts: true, noPublicIngress: true,
  };
  const sandboxes: jest.Mocked<AzureSandboxSdkClient['sandboxes']> = {
    create: jest.fn().mockResolvedValue(model), get: jest.fn().mockResolvedValue(model),
    writeFile: jest.fn().mockResolvedValue({ success: true }),
    startExecSession: jest.fn(), startPortForward: jest.fn(),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const control: jest.Mocked<AzureSandboxControlEvidence> = {
    assertCreatePolicy: jest.fn().mockResolvedValue(undefined),
    inspectIsolation: jest.fn().mockResolvedValue(isolation),
    confirmPermanentDeletion: jest.fn().mockResolvedValue(true),
    assertPrivatePort: jest.fn().mockResolvedValue(undefined),
  };
  const cleanup = { sandboxes: { delete: jest.fn().mockResolvedValue(undefined) } };
  const { transport, ingress } = createAzureSandboxSdkTransport({
    client: { sandboxes }, cleanupClient: cleanup, control, diskImage: 'reviewed-image', now: () => 1000,
  });
  const signal = new AbortController().signal;
  const input = { jobId: 'job-a', cpuMillicores: 1000, memoryMiB: 2048, idleSeconds: 120, deadlineAt: 601_000 };
  const exit = () => ({ receive: jest.fn().mockResolvedValue({ type: 'exitCode', exitCode: 0 }), close: jest.fn().mockResolvedValue(undefined) });
  return { transport, ingress, sandboxes, control, cleanup, signal, input, exit, model };
}

describe('Azure sandbox SDK-facing structural boundary', () => {
  it('does not create if trusted policy rejects and never repeats a lost create response', async () => {
    const { transport, sandboxes, control, input, signal } = fixture();
    const fence = jest.fn().mockResolvedValue(undefined);
    control.assertCreatePolicy.mockRejectedValueOnce(new Error('unreviewed'));
    await expect(transport.create(input, signal, fence)).rejects.toThrow('unreviewed');
    expect(sandboxes.create).not.toHaveBeenCalled();
    expect(fence).not.toHaveBeenCalled();
    fence.mockRejectedValueOnce(new Error('fenced'));
    await expect(transport.create(input, signal, fence)).rejects.toThrow('fenced');
    expect(sandboxes.create).not.toHaveBeenCalled();
    sandboxes.create.mockRejectedValueOnce(new Error('lost'));
    await expect(transport.create(input, signal, fence)).rejects.toThrow('lost');
    expect(sandboxes.create).toHaveBeenCalledTimes(1);
    expect(fence.mock.invocationCallOrder[1]).toBeLessThan(sandboxes.create.mock.invocationCallOrder[0]);
  });

  it('rejects an exhausted native lifecycle before committing the dispatch fence', async () => {
    const { transport, sandboxes, input, signal } = fixture();
    const fence = jest.fn();
    await expect(transport.create({ ...input, deadlineAt: 20_000 }, signal, fence)).rejects.toThrow('lifecycle');
    expect(fence).not.toHaveBeenCalled();
    expect(sandboxes.create).not.toHaveBeenCalled();
  });

  it('uses exact private image and fixed restore/execute commands, with bounded Unicode logs', async () => {
    const { transport, sandboxes, input, signal, exit } = fixture();
    const fence = jest.fn().mockResolvedValue(undefined);
    await expect(transport.create(input, signal, fence)).resolves.toEqual({ nativeId: 'native-a' });
    expect(sandboxes.create).toHaveBeenCalledWith({
      sourcesRef: { diskImage: { id: 'reviewed-image', isPublic: false } },
      resources: { cpu: '1000m', memory: '2048Mi' }, labels: { 'mkety-job': 'job-a' },
      lifecycle: { autoSuspend: { enabled: true, interval: 120, mode: 'None' },
        autoDelete: { enabled: true, trigger: 'AfterCreation', deleteIntervalSeconds: 570 } },
      egressPolicy: { http: { defaultAction: 'Deny', hostRules: [], rules: [], trafficInspection: 'Full' },
        transportRules: { defaultAction: 'Deny', rules: [] }, enforcementMode: 'Enforced', trafficInspection: 'Full' },
      ports: [], connections: [], gatewayConnections: [], credentialRefs: [], volumes: [],
      contentPackageDownloads: [], identitySettings: [],
    }, { abortSignal: signal });
    await expect(transport.execute('native-a', 'build', 10, signal)).rejects.toThrow('unavailable');
    await transport.inspectIsolation('native-a', signal);
    const revision = await createBuilderRevision([{ path: 'index.html', content: '<h1>fixture</h1>' }]);
    const zip = await exportBuilderZip(revision, revision.sha256);
    const restore = exit();
    sandboxes.startExecSession.mockResolvedValueOnce(restore);
    await transport.restore('native-a', zip, DEFAULT_SANDBOX_LIMITS, signal);
    expect(sandboxes.writeFile).toHaveBeenCalledWith('native-a', '/workspace/source.zip', zip, { createDirs: false, abortSignal: signal });
    expect(sandboxes.startExecSession).toHaveBeenCalledWith('native-a', {
      command: '/usr/local/bin/node', arguments: ['/opt/mkety-sandbox/runner.mjs', 'restore'],
      allocateTerminal: false, enableStandardInput: false,
    }, { abortSignal: signal });
    expect(restore.close).toHaveBeenCalledTimes(1);
    const command = exit();
    command.receive.mockResolvedValueOnce({ type: 'stdout', data: new Uint8Array(65536).fill(255) });
    sandboxes.startExecSession.mockResolvedValueOnce(command);
    const result = await transport.execute('native-a', 'build', 10, signal);
    expect(result.status).toBe('succeeded');
    expect(result.outputTruncated).toBe(true);
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(10);
    expect(command.close).toHaveBeenCalledTimes(1);
  });

  it('records a create ID with absent state but does not inspect isolation until Running', async () => {
    const { transport, sandboxes, control, input, signal, model } = fixture();
    sandboxes.create.mockResolvedValueOnce({ id: model.id });
    sandboxes.get.mockResolvedValueOnce({ id: model.id });
    await expect(transport.create(input, signal, async () => {})).resolves.toEqual({ nativeId: model.id });
    expect(control.inspectIsolation).not.toHaveBeenCalled();
    await expect(transport.inspectIsolation(model.id, signal)).resolves.toMatchObject({ nativeId: model.id });
    expect(sandboxes.get).toHaveBeenCalledTimes(2);
    expect(control.inspectIsolation).toHaveBeenCalledTimes(1);
    expect(control.inspectIsolation).toHaveBeenCalledWith(model.id, model, expect.any(AbortSignal));
  });

  it('does not turn an early stream close into a successful execution', async () => {
    const { transport, sandboxes, signal, exit } = fixture();
    await transport.inspectIsolation('native-a', signal);
    const command = exit();
    command.receive.mockResolvedValueOnce({ type: 'closed' });
    sandboxes.startExecSession.mockResolvedValueOnce(command);
    await expect(transport.execute('native-a', 'test', 20, signal)).rejects.toThrow('terminal exit code');
    expect(command.close).toHaveBeenCalledTimes(1);
  });

  it('requires definitive deletion evidence even after a not-found response and uses the cleanup identity', async () => {
    const { transport, sandboxes, cleanup, control, signal } = fixture();
    cleanup.sandboxes.delete.mockRejectedValueOnce({ statusCode: 404 });
    control.confirmPermanentDeletion.mockResolvedValueOnce(false);
    await expect(transport.deletePermanently('native-a', signal)).rejects.toThrow('unconfirmed');
    expect(sandboxes.delete).not.toHaveBeenCalled();
    await expect(transport.deletePermanently('native-a', signal)).resolves.toEqual({ nativeId: 'native-a', deleted: true });
  });

  it('never opens a private tunnel for an unapproved port or rejected control policy', async () => {
    const { ingress, sandboxes, control, signal } = fixture();
    await expect(ingress.read({ nativeId: 'native-a', port: 8080 }, '/', 'GET', signal)).rejects.toThrow('unavailable');
    control.assertPrivatePort.mockRejectedValueOnce(new Error('denied'));
    await expect(ingress.read({ nativeId: 'native-a', port: 3000 }, '/', 'GET', signal)).rejects.toThrow('denied');
    expect(sandboxes.startPortForward).not.toHaveBeenCalled();
  });
});
