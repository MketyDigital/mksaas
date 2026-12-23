import {
  assertSandboxActive,
  assertSandboxHandle,
  assertSandboxPreview,
  assertSandboxRequest,
  type CpuSandboxAdapter,
  type SandboxLimits,
  type SandboxRequest,
  type SandboxScope,
  type SandboxTask,
  type SandboxTaskResult,
} from './contracts';
import type { PrivateArtifact } from '../infrastructure/private-artifacts';

export interface WorkspaceSandboxOpenResult {
  sessionId: string;
  expiresAt: number;
}

interface Session {
  request: SandboxRequest;
  handle: SandboxRequest extends never ? never : import('./contracts').SandboxHandle;
  state: 'active' | 'closing';
  lastActivityAt: number;
  busy: boolean;
  abort: AbortController;
  destroyPromise?: Promise<void>;
}

interface LinkedSignal {
  signal: AbortSignal;
  dispose(): void;
}

function linkSignals(...signals: AbortSignal[]): LinkedSignal {
  const controller = new AbortController();
  const listeners: Array<{ signal: AbortSignal; listener: () => void }> = [];
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    const listener = () => controller.abort(signal.reason);
    listeners.push({ signal, listener });
    signal.addEventListener('abort', listener, { once: true });
  }
  return {
    signal: controller.signal,
    dispose() {
      for (const { signal, listener } of listeners) signal.removeEventListener('abort', listener);
    },
  };
}

function waitForAbort(signal: AbortSignal): { promise: Promise<never>; dispose(): void } {
  let listener: (() => void) | undefined;
  const promise = new Promise<never>((_resolve, reject) => {
    const rejectAborted = () => reject(signal.reason ?? new Error('Sandbox operation was cancelled.'));
    if (signal.aborted) {
      rejectAborted();
      return;
    }
    listener = rejectAborted;
    signal.addEventListener('abort', listener, { once: true });
  });
  return {
    promise,
    dispose() {
      if (listener) signal.removeEventListener('abort', listener);
    },
  };
}

function sameScope(left: SandboxScope, right: SandboxScope): boolean {
  return (
    left.product === right.product &&
    left.tenantId === right.tenantId &&
    left.projectId === right.projectId &&
    left.userId === right.userId
  );
}

function boundedOutput(result: SandboxTaskResult, maxBytes: number): SandboxTaskResult {
  if (
    !['succeeded', 'failed', 'timed-out', 'cancelled'].includes(result.status) ||
    typeof result.output !== 'string' ||
    typeof result.outputTruncated !== 'boolean'
  ) {
    throw new Error('Sandbox returned an invalid task result.');
  }
  const bytes = new TextEncoder().encode(result.output);
  if (bytes.byteLength <= maxBytes) return result;
  return {
    ...result,
    output: new TextDecoder().decode(bytes.subarray(0, maxBytes)),
    outputTruncated: true,
  };
}

function validLimits(limits: SandboxLimits): void {
  assertSandboxRequest({
    sandboxId: 'sandbox-validation',
    scope: {
      product: 'ai-workspace',
      tenantId: 'tenant-validation',
      projectId: 'project-validation',
      userId: 'user-validation',
    },
    source: {
      revision: {
        product: 'ai-workspace',
        tenantId: 'tenant-validation',
        projectId: 'project-validation',
        artifactId: 'artifact-validation',
        revisionId: 'revision-validation',
      },
      storage: 'azure-blob',
      sha256: 'a'.repeat(64),
      byteLength: 1,
      contentType: 'application/zip',
    },
    limits,
  });
}

export interface WorkspaceSandboxManagerOptions {
  /** Provider calls are rejected until an explicitly accepted adapter is enabled. */
  enabled?: boolean;
  adapter?: CpuSandboxAdapter;
  expectedPreviewOrigin: string;
  now?: () => number;
}

/**
 * Server-side, process-local lifecycle controller. Provider adapters must restore
 * only request.source's exact verified revision into an isolated sandbox, with
 * bounded archive extraction and no platform credentials or ambient egress.
 * The controller never exposes provider handles to a browser.
 */
export function createWorkspaceSandboxManager(options: WorkspaceSandboxManagerOptions) {
  const enabled = options.enabled === true;
  const adapter = options.adapter;
  const now = options.now ?? Date.now;
  const sessions = new Map<string, Session>();
  const previewOrigin = new URL(options.expectedPreviewOrigin);
  if (previewOrigin.protocol !== 'https:' || previewOrigin.origin !== options.expectedPreviewOrigin) {
    throw new Error('Sandbox preview origin must be a canonical HTTPS origin.');
  }
  if (enabled && !adapter) throw new Error('Enabled sandbox requires a provider adapter.');

  function assertEnabled(): asserts adapter is CpuSandboxAdapter {
    if (!enabled || !adapter) throw new Error('Workspace execution is unavailable.');
  }

  function currentTime(): number {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Sandbox clock is invalid.');
    return value;
  }

  function ownedSession(scope: SandboxScope, sessionId: string): Session {
    const session = sessions.get(sessionId);
    if (!session || !sameScope(scope, session.request.scope)) throw new Error('Sandbox session is unavailable.');
    if (session.state !== 'active') throw new Error('Sandbox session is closing.');
    return session;
  }

  async function destroy(sessionId: string, session: Session): Promise<void> {
    assertEnabled();
    session.state = 'closing';
    session.abort.abort(new Error('Sandbox session is closing.'));
    session.destroyPromise ??= adapter.destroy(session.handle, new AbortController().signal);
    try {
      await session.destroyPromise;
      sessions.delete(sessionId);
    } catch (error) {
      session.destroyPromise = undefined;
      throw error;
    }
  }

  function assertUsable(session: Session, at: number): void {
    assertSandboxActive(session.handle, at);
    if (at - session.lastActivityAt >= session.request.limits.idleSeconds * 1000) {
      throw new Error('Sandbox session has expired.');
    }
  }

  return {
    async open(
      input: Omit<SandboxRequest, 'sandboxId'>,
      signal: AbortSignal,
    ): Promise<WorkspaceSandboxOpenResult> {
      assertEnabled();
      signal.throwIfAborted();
      const sessionId = crypto.randomUUID().toLowerCase();
      const request: SandboxRequest = { ...input, sandboxId: sessionId };
      assertSandboxRequest(request);
      const activeForUser = [...sessions.values()].filter(
        (session) =>
          session.state === 'active' &&
          session.request.scope.userId === request.scope.userId,
      );
      if (activeForUser.length >= 1) throw new Error('A workspace sandbox is already active for this user.');

      const session: Session = {
        request,
        handle: undefined as unknown as Session['handle'],
        state: 'active',
        lastActivityAt: currentTime(),
        busy: true,
        abort: new AbortController(),
      };
      sessions.set(sessionId, session);
      try {
        const handle = await adapter.create(request, signal);
        session.handle = handle;
        assertSandboxHandle(request, adapter, handle);
        assertSandboxActive(handle, currentTime());
        if (handle.expiresAt > session.lastActivityAt + request.limits.sessionSeconds * 1000) {
          throw new Error('Sandbox session exceeds its configured lifetime.');
        }
        signal.throwIfAborted();
        session.lastActivityAt = currentTime();
        session.busy = false;
        return { sessionId, expiresAt: handle.expiresAt };
      } catch (error) {
        if (session.handle) {
          try {
            await destroy(sessionId, session);
          } catch {
            // Keep the closing record so the cleanup sweep can retry.
          }
        } else {
          sessions.delete(sessionId);
        }
        throw error;
      }
    },

    async execute(
      scope: SandboxScope,
      sessionId: string,
      task: SandboxTask,
      signal: AbortSignal,
    ): Promise<SandboxTaskResult> {
      assertEnabled();
      const session = ownedSession(scope, sessionId);
      if (session.busy) throw new Error('Sandbox session is busy.');
      const at = currentTime();
      try {
        assertUsable(session, at);
      } catch (error) {
        await destroy(sessionId, session);
        throw error;
      }
      signal.throwIfAborted();
      session.busy = true;
      session.lastActivityAt = at;
      const timeout = new AbortController();
      const timeoutMs = Math.max(1, session.handle.expiresAt - at);
      const timer = setTimeout(
        () => timeout.abort(new DOMException('Sandbox session timed out.', 'TimeoutError')),
        timeoutMs,
      );
      const linked = linkSignals(signal, session.abort.signal, timeout.signal);
      const aborted = waitForAbort(linked.signal);
      try {
        const execution = adapter.execute(session.handle, task, linked.signal);
        const result = await Promise.race([execution, aborted.promise]);
        session.lastActivityAt = currentTime();
        return boundedOutput(result, session.request.limits.maxOutputBytes);
      } catch (error) {
        if (timeout.signal.aborted) {
          await destroy(sessionId, session);
          return { status: 'timed-out', output: '', outputTruncated: false };
        }
        if (signal.aborted || session.abort.signal.aborted) {
          await destroy(sessionId, session);
        }
        throw error;
      } finally {
        clearTimeout(timer);
        linked.dispose();
        aborted.dispose();
        session.busy = false;
      }
    },

    async preview(
      scope: SandboxScope,
      sessionId: string,
      port: number,
      signal: AbortSignal,
    ) {
      assertEnabled();
      const session = ownedSession(scope, sessionId);
      if (session.busy) throw new Error('Sandbox session is busy.');
      if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
        throw new Error('Sandbox preview port is invalid.');
      }
      const at = currentTime();
      try {
        assertUsable(session, at);
      } catch (error) {
        await destroy(sessionId, session);
        throw error;
      }
      signal.throwIfAborted();
      session.busy = true;
      const linked = linkSignals(signal, session.abort.signal);
      try {
        const preview = await adapter.preview(session.handle, port, linked.signal);
        const url = new URL(preview.url);
        if (url.search || url.hash) throw new Error('Sandbox preview URL must not carry credentials.');
        assertSandboxPreview(session.handle, preview, previewOrigin.origin, currentTime());
        session.lastActivityAt = currentTime();
        return preview;
      } catch (error) {
        if (signal.aborted) await destroy(sessionId, session);
        throw error;
      } finally {
        linked.dispose();
        session.busy = false;
      }
    },

    async close(scope: SandboxScope, sessionId: string): Promise<boolean> {
      assertEnabled();
      const session = sessions.get(sessionId);
      if (!session || !sameScope(scope, session.request.scope)) return false;
      await destroy(sessionId, session);
      return true;
    },

    async reapExpired(): Promise<number> {
      assertEnabled();
      const at = currentTime();
      let cleaned = 0;
      for (const [sessionId, session] of sessions) {
        if (session.state === 'closing' || at >= session.handle.expiresAt ||
            at - session.lastActivityAt >= session.request.limits.idleSeconds * 1000) {
          try {
            await destroy(sessionId, session);
            cleaned += 1;
          } catch {
            // Preserve the record; a later sweep can retry provider cleanup.
          }
        }
      }
      return cleaned;
    },
  };
}

export function workspaceSandboxSource(artifact: PrivateArtifact): PrivateArtifact {
  if (artifact.revision.product !== 'ai-workspace') {
    throw new Error('Workspace sandbox source must be an AI Workspace artifact.');
  }
  return artifact;
}
