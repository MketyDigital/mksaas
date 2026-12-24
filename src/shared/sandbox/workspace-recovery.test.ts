/** @jest-environment node */

import type { SandboxRequest } from './contracts';
import { recoverWorkspaceSandbox } from './workspace-recovery';

const scope = { product: 'ai-workspace' as const, tenantId: 'tenant', projectId: 'project', userId: 'user' };
const request: SandboxRequest = {
  sandboxId: 'sandbox-1',
  scope,
  source: {
    revision: { product: scope.product, tenantId: scope.tenantId, projectId: scope.projectId,
      artifactId: 'artifact', revisionId: 'revision' },
    storage: 'azure-blob',
    sha256: 'a'.repeat(64),
    byteLength: 1,
    contentType: 'application/zip',
  },
  limits: { cpuMillicores: 1000, memoryMiB: 2048, idleSeconds: 120, sessionSeconds: 600,
    maxOutputBytes: 65536, maxSourceBytes: 50000000, maxExtractedBytes: 200000000 },
};

describe('workspace sandbox recovery', () => {
  it('requires the recorded provider before revoking', async () => {
    const revoke = jest.fn(async () => {});
    const adapter = { provider: 'fixture', version: 'v1', revoke };
    await expect(recoverWorkspaceSandbox(request, { provider: 'other', version: 'v1' }, adapter,
      new AbortController().signal)).rejects.toThrow('provider does not match');
    expect(revoke).not.toHaveBeenCalled();
    await expect(recoverWorkspaceSandbox(request, adapter, adapter, new AbortController().signal)).resolves.toBeUndefined();
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid scope before contacting the provider', async () => {
    const revoke = jest.fn(async () => {});
    const adapter = { provider: 'fixture', version: 'v1', revoke };
    await expect(recoverWorkspaceSandbox({ ...request, scope: { ...scope, projectId: 'other' } }, adapter, adapter,
      new AbortController().signal)).rejects.toThrow('scope');
    expect(revoke).not.toHaveBeenCalled();
  });

  it('does not report success when revocation ignores cancellation', async () => {
    const controller = new AbortController();
    let started = () => {};
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const adapter = { provider: 'fixture', version: 'v1', async revoke() {
      started();
      return new Promise<void>(() => {});
    } };
    const pending = recoverWorkspaceSandbox(request, adapter, adapter, controller.signal);
    await ready;
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
  });
});
