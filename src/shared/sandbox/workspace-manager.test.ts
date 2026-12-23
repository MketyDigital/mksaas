import { DEFAULT_SANDBOX_LIMITS, type CpuSandboxAdapter } from './contracts';
import { createWorkspaceSandboxManager } from './workspace-manager';

const scope = {
  product: 'ai-workspace' as const,
  tenantId: 'tenant-a',
  projectId: 'project-a',
  userId: 'user-a',
};
const source = {
  revision: {
    product: scope.product,
    tenantId: scope.tenantId,
    projectId: scope.projectId,
    artifactId: 'source-a',
    revisionId: 'revision-a',
  },
  storage: 'azure-blob' as const,
  sha256: 'a'.repeat(64),
  byteLength: 1024,
  contentType: 'application/zip',
};
const input = { scope, source, limits: DEFAULT_SANDBOX_LIMITS };
const previewOrigin = 'https://sandbox.example.test';

function fixture(now: () => number, overrides: Partial<CpuSandboxAdapter> = {}) {
  const destroyed: string[] = [];
  const adapter: CpuSandboxAdapter = {
    provider: 'fixture',
    version: 'v1',
    async create(request) {
      return {
        sandboxId: request.sandboxId,
        scope: request.scope,
        provider: this.provider,
        providerVersion: this.version,
        expiresAt: now() + request.limits.sessionSeconds * 1000,
      };
    },
    async execute(_handle, task, signal) {
      signal.throwIfAborted();
      return { status: 'succeeded', output: task, outputTruncated: false };
    },
    async preview(handle, port, signal) {
      signal.throwIfAborted();
      return { url: previewOrigin + '/' + port, expiresAt: Math.min(handle.expiresAt, now() + 30_000) };
    },
    async destroy(handle) {
      destroyed.push(handle.sandboxId);
    },
    ...overrides,
  };
  const manager = createWorkspaceSandboxManager({ enabled: true, adapter, expectedPreviewOrigin: previewOrigin, now });
  return { manager, destroyed };
}

describe('provider-neutral AI Workspace sandbox manager', () => {
  it('fails closed until explicitly enabled', async () => {
    const manager = createWorkspaceSandboxManager({ expectedPreviewOrigin: previewOrigin });
    await expect(manager.open(input, new AbortController().signal)).rejects.toThrow('unavailable');
  });

  it('keeps provider handles private, bounds logs and checks the preview origin', async () => {
    const now = () => 1_000;
    const { manager } = fixture(now, {
      async execute(_handle, _task, signal) {
        signal.throwIfAborted();
        return { status: 'succeeded', output: 'x'.repeat(70_000), outputTruncated: false };
      },
    });
    const opened = await manager.open(input, new AbortController().signal);
    expect(opened.sessionId).not.toBe('');
    expect(opened.expiresAt).toBe(601_000);
    const result = await manager.execute(scope, opened.sessionId, 'build', new AbortController().signal);
    expect(result.output).toHaveLength(DEFAULT_SANDBOX_LIMITS.maxOutputBytes);
    expect(result.outputTruncated).toBe(true);
    await expect(manager.preview(scope, opened.sessionId, 3000, new AbortController().signal)).resolves.toMatchObject({
      url: previewOrigin + '/3000',
    });
    expect(await manager.close({ ...scope, userId: 'user-b' }, opened.sessionId)).toBe(false);
    await expect(manager.close(scope, opened.sessionId)).resolves.toBe(true);
  });

  it('prevents a second active session for one user and reaps idle sessions', async () => {
    let time = 1_000;
    const { manager, destroyed } = fixture(() => time);
    const opened = await manager.open(input, new AbortController().signal);
    await expect(manager.open(input, new AbortController().signal)).rejects.toThrow('already active');
    time += DEFAULT_SANDBOX_LIMITS.idleSeconds * 1000;
    await expect(manager.reapExpired()).resolves.toBe(1);
    expect(destroyed).toEqual([opened.sessionId]);
  });

  it('destroys the sandbox when an active task is cancelled', async () => {
    const { manager, destroyed } = fixture(() => 1_000, {
      async execute(_handle, _task, signal) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    });
    const opened = await manager.open(input, new AbortController().signal);
    const abort = new AbortController();
    const pending = manager.execute(scope, opened.sessionId, 'test', abort.signal);
    abort.abort(new Error('cancelled by caller'));
    await expect(pending).rejects.toThrow('cancelled by caller');
    expect(destroyed).toEqual([opened.sessionId]);
  });

  it('rejects preview credentials and invalid ports', async () => {
    const { manager } = fixture(() => 1_000, {
      async preview(handle) {
        return { url: previewOrigin + '/?token=secret', expiresAt: handle.expiresAt - 1 };
      },
    });
    const opened = await manager.open(input, new AbortController().signal);
    await expect(manager.preview(scope, opened.sessionId, 3000, new AbortController().signal)).rejects.toThrow(
      'credentials',
    );
    await expect(manager.preview(scope, opened.sessionId, 80, new AbortController().signal)).rejects.toThrow('port');
  });
});
