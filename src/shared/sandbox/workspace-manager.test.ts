/** @jest-environment node */

import { createBuilderRevision } from '@/features/projects/workspaces/ai/builder-revision';
import { exportBuilderZip } from '@/features/projects/workspaces/ai/builder-export';
import { type CpuSandboxAdapter, DEFAULT_SANDBOX_LIMITS, type SandboxHandle } from './contracts';
import { createWorkspaceSandboxManager, type WorkspaceSandboxSourceReader } from './workspace-manager';
import type { ArtifactScope, PrivateArtifact } from '../infrastructure/private-artifacts';

const scope = {
  product: 'ai-workspace' as const,
  tenantId: 'tenant-a',
  projectId: 'project-a',
  userId: 'user-a',
};
const previewOrigin = 'https://sandbox.example.test';

async function sourceFixture() {
  const revision = await createBuilderRevision([
    { path: 'index.html', content: '<!doctype html><html><body><h1>Fixture</h1></body></html>' },
  ]);
  const bytes = await exportBuilderZip(revision, revision.sha256);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const source: PrivateArtifact = {
    revision: {
      product: scope.product,
      tenantId: scope.tenantId,
      projectId: scope.projectId,
      artifactId: 'source-a',
      revisionId: 'revision-a',
    },
    storage: 'azure-blob',
    sha256,
    byteLength: bytes.byteLength,
    contentType: 'application/zip',
  };
  const reader = {
    async resolve(_scope: ArtifactScope, artifactId: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (artifactId !== source.revision.artifactId) throw new Error('missing source');
      return source;
    },
    async read(_artifact: PrivateArtifact, maxBytes: number, signal: AbortSignal): Promise<ArrayBuffer> {
      signal.throwIfAborted();
      if (bytes.byteLength > maxBytes) throw new Error('source too large');
      return bytes.slice().buffer;
    },
  };
  return { source, reader, bytes };
}

async function setup(
  now: () => number,
  overrides: Partial<CpuSandboxAdapter> = {},
  readerOverrides: Partial<WorkspaceSandboxSourceReader> = {},
) {
  const { source, reader, bytes } = await sourceFixture();
  const sourceReader = { ...reader, ...readerOverrides };
  const destroyed: string[] = [];
  const restored: number[] = [];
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
    async restore(_handle, archive, limits, signal) {
      signal.throwIfAborted();
      expect(limits.maxExtractedBytes).toBe(DEFAULT_SANDBOX_LIMITS.maxExtractedBytes);
      restored.push(archive.byteLength);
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
  const manager = createWorkspaceSandboxManager({
    enabled: true,
    adapter,
    sourceReader,
    authorizer: {
      async assertCanExecute(_scope, signal) {
        signal.throwIfAborted();
      },
    },
    expectedPreviewOrigin: previewOrigin,
    now,
  });
  return {
    manager,
    source,
    input: { scope, source, limits: DEFAULT_SANDBOX_LIMITS },
    bytes,
    destroyed,
    restored,
  };
}

describe('provider-neutral AI Workspace sandbox manager', () => {
  it('fails closed until explicitly enabled', async () => {
    const manager = createWorkspaceSandboxManager({ expectedPreviewOrigin: previewOrigin });
    const { source } = await sourceFixture();
    await expect(
      manager.open({ scope, source, limits: DEFAULT_SANDBOX_LIMITS }, new AbortController().signal),
    ).rejects.toThrow('unavailable');
  });

  it('verifies and restores the pinned archive, bounds logs and checks the preview origin', async () => {
    const { manager, input, bytes, restored } = await setup(() => 1_000, {
      async execute(_handle, _task, signal) {
        signal.throwIfAborted();
        return { status: 'succeeded', output: 'x'.repeat(70_000), outputTruncated: false };
      },
    });
    const opened = await manager.open(input, new AbortController().signal);
    expect(opened.sessionId).not.toBe('');
    expect(opened.expiresAt).toBe(601_000);
    expect(restored).toEqual([bytes.byteLength]);
    const result = await manager.execute(scope, opened.sessionId, 'build', new AbortController().signal);
    expect(result.output).toHaveLength(DEFAULT_SANDBOX_LIMITS.maxOutputBytes);
    expect(result.outputTruncated).toBe(true);
    await expect(manager.preview(scope, opened.sessionId, 3000, new AbortController().signal)).resolves.toMatchObject({
      url: previewOrigin + '/3000',
    });
    expect(await manager.close({ ...scope, userId: 'user-b' }, opened.sessionId)).toBe(false);
    await expect(manager.close(scope, opened.sessionId)).resolves.toBe(true);
  });

  it('accepts a provider lifetime measured from allocation rather than source-read start', async () => {
    let time = 1_000;
    const { manager, input } = await setup(() => time, {}, {
      async resolve(): Promise<PrivateArtifact> { time += 2_000; return input.source; },
    });
    const opened = await manager.open(input, new AbortController().signal);
    expect(opened.expiresAt).toBe(603_000);
    await manager.close(scope, opened.sessionId);
  });

  it('uses a stable task identity and reports the provider dispatch boundary', async () => {
    const { manager, input } = await setup(() => 1_000);
    let providerCreateStarted = false;
    const sandboxId = '00000000-0000-4000-8000-000000000001';
    const opened = await manager.open(
      { ...input, sandboxId },
      new AbortController().signal,
      () => {
        providerCreateStarted = true;
      },
    );
    expect(opened.sessionId).toBe(sandboxId);
    expect(providerCreateStarted).toBe(true);
    await expect(manager.close(scope, sandboxId)).resolves.toBe(true);
  });

  it('settles promptly when provider creation ignores cancellation and destroys its late handle', async () => {
    let finishCreate: ((handle: SandboxHandle) => void) | undefined;
    let markCreateStarted = () => {};
    const createStarted = new Promise<void>((resolve) => {
      markCreateStarted = resolve;
    });
    const { manager, input, destroyed } = await setup(() => 1_000, {
      async create() {
        markCreateStarted();
        return new Promise<SandboxHandle>((resolve) => {
          finishCreate = resolve;
        });
      },
    });
    const sandboxId = '00000000-0000-4000-8000-000000000003';
    const abort = new AbortController();
    const opening = manager.open({ ...input, sandboxId }, abort.signal);
    await createStarted;
    abort.abort(new Error('open cancelled'));
    const outcome = await Promise.race([
      opening.then(() => 'settled' as const, () => 'settled' as const),
      new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 25)),
    ]);
    finishCreate?.({
      sandboxId,
      scope: input.scope,
      provider: 'fixture',
      providerVersion: 'v1',
      expiresAt: 601_000,
    });
    await expect(opening).rejects.toThrow('open cancelled');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(outcome).toBe('settled');
    expect(destroyed).toEqual([sandboxId]);
  });

  it.each(['resolve', 'read'] as const)(
    'settles promptly when private source %s ignores cancellation',
    async (method) => {
      let markStarted = () => {};
      const started = new Promise<void>((resolve) => {
        markStarted = () => resolve();
      });
      const readerOverrides: Partial<WorkspaceSandboxSourceReader> = method === 'resolve'
        ? {
            async resolve() {
              markStarted();
              return new Promise<PrivateArtifact>(() => {});
            },
          }
        : {
            async read() {
              markStarted();
              return new Promise<ArrayBuffer>(() => {});
            },
          };
      const { manager, input } = await setup(() => 1_000, {}, readerOverrides);
      const abort = new AbortController();
      const opening = manager.open(input, abort.signal);
      await started;
      abort.abort(new Error('source cancelled'));
      const outcome = await Promise.race([
        opening.then(() => 'settled' as const, () => 'settled' as const),
        new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 25)),
      ]);
      expect(outcome).toBe('settled');
      await expect(opening).rejects.toThrow('source cancelled');
    },
  );

  it('does not dispatch until the asynchronous recovery journal commits', async () => {
    let commit = () => {};
    let journalStarted = () => {};
    const ready = new Promise<void>((resolve) => { journalStarted = resolve; });
    const journal = new Promise<void>((resolve) => { commit = resolve; });
    const { manager, input, restored } = await setup(() => 1_000);
    const opening = manager.open(input, new AbortController().signal, async () => {
      journalStarted();
      await journal;
    });
    await ready;
    expect(restored).toEqual([]);
    commit();
    const opened = await opening;
    expect(restored).toHaveLength(1);
    await manager.close(scope, opened.sessionId);
  });

  it('does not create a provider resource if journal admission fails', async () => {
    const create = jest.fn(async (): Promise<SandboxHandle> => { throw new Error('unexpected create'); });
    const { manager, input } = await setup(() => 1_000, { create });
    await expect(manager.open(input, new AbortController().signal, async () => {
      throw new Error('journal unavailable');
    })).rejects.toThrow('journal unavailable');
    expect(create).not.toHaveBeenCalled();
  });

  it('never destroys an untrusted handle returned for another sandbox', async () => {
    const { manager, input, destroyed } = await setup(() => 1_000, {
      async create(request) {
        return {
          sandboxId: 'other-sandbox', scope: request.scope,
          provider: 'fixture', providerVersion: 'v1', expiresAt: 601_000,
        };
      },
    });
    await expect(manager.open(input, new AbortController().signal)).rejects.toThrow('does not belong');
    expect(destroyed).toEqual([]);
  });

  it('cancels an unresponsive restore and destroys the verified handle', async () => {
    let markStarted = () => {};
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const { manager, input, destroyed } = await setup(() => 1_000, {
      async restore() {
        markStarted();
        return new Promise<void>(() => {});
      },
    });
    const abort = new AbortController();
    const opening = manager.open(input, abort.signal);
    await started;
    const rejected = expect(opening).rejects.toThrow('restore cancelled');
    abort.abort(new Error('restore cancelled'));
    await rejected;
    expect(destroyed).toHaveLength(1);
  });

  it('bounds provider cleanup and retries a closing session', async () => {
    let destroyCalls = 0;
    const confirmedDestroyed: string[] = [];
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) =>
      originalTimeout(Math.min(milliseconds, 15)),
    );
    try {
      const { manager, input } = await setup(() => 1_000, {
        async destroy(handle, signal) {
          destroyCalls += 1;
          if (destroyCalls === 1) return new Promise<void>(() => {});
          signal.throwIfAborted();
          confirmedDestroyed.push(handle.sandboxId);
        },
      });
      const opened = await manager.open(input, new AbortController().signal);
      const closing = manager.close(scope, opened.sessionId);
      const outcome = await Promise.race([
        closing.then(() => 'settled' as const, () => 'settled' as const),
        new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 25)),
      ]);
      expect(outcome).toBe('settled');
      await expect(closing).rejects.toThrow();
      expect(destroyCalls).toBe(1);
      await expect(manager.reapExpired()).resolves.toBe(1);
      expect(destroyCalls).toBe(2);
      expect(confirmedDestroyed).toEqual([opened.sessionId]);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('prevents a second active session for one user and reaps idle sessions', async () => {
    let time = 1_000;
    const { manager, input, destroyed } = await setup(() => time);
    const opened = await manager.open(input, new AbortController().signal);
    await expect(manager.open(input, new AbortController().signal)).rejects.toThrow('already active');
    time += DEFAULT_SANDBOX_LIMITS.idleSeconds * 1000;
    await expect(manager.reapExpired()).resolves.toBe(1);
    expect(destroyed).toEqual([opened.sessionId]);
  });

  it('cleans an idle user session before opening the next one', async () => {
    let time = 1_000;
    const { manager, input, destroyed } = await setup(() => time);
    const first = await manager.open(input, new AbortController().signal);
    time += DEFAULT_SANDBOX_LIMITS.idleSeconds * 1000;
    const second = await manager.open(input, new AbortController().signal);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(destroyed).toEqual([first.sessionId]);
  });

  it('destroys the sandbox when an active task is cancelled', async () => {
    let markStarted = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = () => resolve();
    });
    const { manager, input, destroyed } = await setup(() => 1_000, {
      async execute(_handle, _task, signal) {
        markStarted();
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    });
    const opened = await manager.open(input, new AbortController().signal);
    const abort = new AbortController();
    const pending = manager.execute(scope, opened.sessionId, 'test', abort.signal);
    await started;
    abort.abort(new Error('cancelled by caller'));
    await expect(pending).rejects.toThrow('cancelled by caller');
    expect(destroyed).toEqual([opened.sessionId]);
  });

  it('rejects preview credentials and invalid ports', async () => {
    const { manager, input } = await setup(() => 1_000, {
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

  it('rejects a source whose verified revision does not match the requested revision', async () => {
    const { manager, input } = await setup(() => 1_000);
    const mismatched = {
      ...input,
      source: { ...input.source, revision: { ...input.source.revision, revisionId: 'other-revision' } },
    };
    await expect(manager.open(mismatched, new AbortController().signal)).rejects.toThrow('Pinned workspace source');
  });
});
