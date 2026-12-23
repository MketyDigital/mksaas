import {
  assertSandboxActive,
  assertSandboxHandle,
  assertSandboxPreview,
  assertSandboxRequest,
  type CpuSandboxAdapter,
  DEFAULT_SANDBOX_LIMITS,
  type SandboxRequest,
} from './contracts';

const scope = {
  product: 'ai-workspace' as const,
  tenantId: 'tenant-a',
  projectId: 'project-a',
  userId: 'user-a',
};
const request: SandboxRequest = {
  sandboxId: 'sandbox-a',
  scope,
  source: {
    revision: {
      product: scope.product,
      tenantId: scope.tenantId,
      projectId: scope.projectId,
      artifactId: 'source-a',
      revisionId: 'revision-a',
    },
    storage: 'azure-blob',
    sha256: 'a'.repeat(64),
    byteLength: 1024,
    contentType: 'application/zip',
  },
  limits: DEFAULT_SANDBOX_LIMITS,
};

describe('offline CPU sandbox lifecycle', () => {
  it.each(['azure-fixture', 'cloudflare-fixture'])('reuses the same lifecycle with %s', async (provider) => {
    const signal = new AbortController().signal;
    const previewOrigin = 'https://sandbox.example.test';
    const calls: string[] = [];
    let destroyed = false;
    const adapter: CpuSandboxAdapter = {
      provider,
      version: 'fixture-v1',
      async create(input) {
        assertSandboxRequest(input);
        calls.push('create');
        return {
          sandboxId: input.sandboxId,
          scope: input.scope,
          provider,
          providerVersion: this.version,
          expiresAt: 100,
        };
      },
      async restore(handle, bytes, limits, currentSignal) {
        assertSandboxHandle(request, this, handle);
        currentSignal.throwIfAborted();
        expect(bytes.byteLength).toBe(request.source.byteLength);
        expect(limits.maxExtractedBytes).toBe(DEFAULT_SANDBOX_LIMITS.maxExtractedBytes);
        calls.push('restore');
      },
      async execute(handle, task, currentSignal) {
        assertSandboxHandle(request, this, handle);
        assertSandboxActive(handle, 10);
        currentSignal.throwIfAborted();
        if (destroyed) throw new Error('Sandbox was destroyed.');
        calls.push(task);
        return { status: 'succeeded', output: task, outputTruncated: false };
      },
      async preview(handle, port) {
        assertSandboxHandle(request, this, handle);
        if (destroyed) throw new Error('Sandbox was destroyed.');
        calls.push('preview');
        return { url: `${previewOrigin}/${port}`, expiresAt: 90 };
      },
      async destroy(handle) {
        assertSandboxHandle(request, this, handle);
        if (!destroyed) calls.push('destroy');
        destroyed = true;
      },
    };
    const handle = await adapter.create(request, signal);
    await adapter.restore(handle, new Uint8Array(request.source.byteLength), request.limits, signal);
    for (const task of ['run', 'build', 'test'] as const) {
      await expect(adapter.execute(handle, task, signal)).resolves.toMatchObject({ status: 'succeeded' });
    }
    const preview = await adapter.preview(handle, 3000, signal);
    expect(() => assertSandboxPreview(handle, preview, previewOrigin, 10)).not.toThrow();
    const abort = new AbortController();
    abort.abort();
    await expect(adapter.execute(handle, 'build', abort.signal)).rejects.toThrow();
    await adapter.destroy(handle, signal);
    await adapter.destroy(handle, signal);
    await expect(adapter.preview(handle, 3000, signal)).rejects.toThrow('destroyed');
    expect(calls).toEqual(['create', 'restore', 'run', 'build', 'test', 'preview', 'destroy']);
  });

  it('rejects unrelated source revisions and invalid resource limits', () => {
    expect(() => assertSandboxRequest({ ...request, scope: { ...scope, tenantId: 'tenant-b' } })).toThrow();
    expect(() => assertSandboxRequest({ ...request, limits: { ...request.limits, cpuMillicores: 2001 } })).toThrow();
    expect(() => assertSandboxRequest({ ...request, limits: { ...request.limits, idleSeconds: 601 } })).toThrow();
    expect(() => assertSandboxRequest({ ...request, limits: { ...request.limits, maxSourceBytes: 50_000_001 } })).toThrow();
    expect(() => assertSandboxRequest({ ...request, limits: { ...request.limits, maxExtractedBytes: 200_000_001 } })).toThrow();
  });

  it('rejects a different user, version, expired session and untrusted preview origin', () => {
    const adapter = { provider: 'fixture', version: 'v1' };
    const handle = { sandboxId: request.sandboxId, scope, provider: 'fixture', providerVersion: 'v1', expiresAt: 100 };
    expect(() => assertSandboxHandle({ ...request, scope: { ...scope, userId: 'user-b' } }, adapter, handle)).toThrow();
    expect(() => assertSandboxHandle(request, { ...adapter, version: 'v2' }, handle)).toThrow();
    expect(() => assertSandboxActive(handle, 100)).toThrow();
    const origin = 'https://sandbox.example.test';
    for (const preview of [
      { url: 'https://app.example.test/', expiresAt: 90 },
      { url: 'https://user@sandbox.example.test/', expiresAt: 90 },
      { url: origin, expiresAt: 101 },
      { url: origin, expiresAt: 10 },
    ])
      expect(() => assertSandboxPreview(handle, preview, origin, 10)).toThrow();
  });
});
