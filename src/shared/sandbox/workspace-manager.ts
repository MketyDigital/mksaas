import {
  assertSandboxActive,
  assertSandboxHandle,
  assertSandboxPreview,
  assertSandboxRequest,
  type CpuSandboxAdapter,
  type SandboxHandle,
  type SandboxRequest,
  type SandboxScope,
  type SandboxTask,
  type SandboxTaskResult,
} from './contracts';
import { assertWorkspaceSourceArchive } from './workspace-archive';
import {
  type ArtifactScope,
  type PrivateArtifact,
  verifyArtifactBytes,
} from '../infrastructure/private-artifacts';

export interface WorkspaceSandboxOpenResult {
  sessionId: string;
  expiresAt: number;
}

interface Session {
  request: SandboxRequest;
  handle: SandboxHandle | null;
  state: 'opening' | 'active' | 'closing';
  lastActivityAt: number;
  busy: boolean;
  abort: AbortController;
  destroyPromise?: Promise<void>;
}

type ActiveSession = Session & { handle: SandboxHandle; state: 'active' };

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

async function runUntilAborted<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const aborted = waitForAbort(signal);
  try {
    return await Promise.race([Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    }), aborted.promise]);
  } finally {
    aborted.dispose();
  }
}

const SANDBOX_CLEANUP_TIMEOUT_MS = 15_000;

function sameSource(left: PrivateArtifact, right: PrivateArtifact): boolean {
  return (
    left.revision.product === right.revision.product &&
    left.revision.tenantId === right.revision.tenantId &&
    left.revision.projectId === right.revision.projectId &&
    left.revision.artifactId === right.revision.artifactId &&
    left.revision.revisionId === right.revision.revisionId &&
    left.storage === right.storage &&
    left.sha256 === right.sha256 &&
    left.byteLength === right.byteLength &&
    left.contentType === right.contentType
  );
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
  const encoder = new TextEncoder();
  let output = new TextDecoder().decode(bytes.subarray(0, maxBytes));
  while (encoder.encode(output).byteLength > maxBytes) output = output.slice(0, -1);
  return { ...result, output, outputTruncated: true };
}

export interface WorkspaceSandboxSourceReader {
  /** Resolve only a ready artifact revision inside this authorized project. */
  resolve(scope: ArtifactScope, artifactId: string, signal: AbortSignal): Promise<PrivateArtifact>;
  /** Read exact bytes from the artifact's recorded private storage provider. */
  read(artifact: PrivateArtifact, maxBytes: number, signal: AbortSignal): Promise<ArrayBuffer>;
}

export interface WorkspaceSandboxAuthorizer {
  /** Resolve project membership and the workspace execution entitlement from trusted server identity. */
  assertCanExecute(scope: SandboxScope, signal: AbortSignal): Promise<void>;
}

export interface WorkspaceSandboxManagerOptions {
  /** Provider calls are rejected until an explicitly accepted adapter is enabled. */
  enabled?: boolean;
  adapter?: CpuSandboxAdapter;
  sourceReader?: WorkspaceSandboxSourceReader;
  authorizer?: WorkspaceSandboxAuthorizer;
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
  const sourceReader = options.sourceReader;
  const authorizer = options.authorizer;
  const now = options.now ?? Date.now;
  const sessions = new Map<string, Session>();
  const previewOrigin = new URL(options.expectedPreviewOrigin);
  if (previewOrigin.protocol !== 'https:' || previewOrigin.origin !== options.expectedPreviewOrigin) {
    throw new Error('Sandbox preview origin must be a canonical HTTPS origin.');
  }
  if (enabled && (!adapter || !sourceReader || !authorizer)) {
    throw new Error('Enabled sandbox requires an adapter, private source reader and server authorizer.');
  }

  function requireRuntime() {
    if (!enabled || !adapter || !sourceReader || !authorizer) {
      throw new Error('Workspace execution is unavailable.');
    }
    return { adapter, sourceReader, authorizer };
  }

  function currentTime(): number {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Sandbox clock is invalid.');
    return value;
  }

  function ownedSession(scope: SandboxScope, sessionId: string): ActiveSession {
    const session = sessions.get(sessionId);
    if (!session || !sameScope(scope, session.request.scope)) throw new Error('Sandbox session is unavailable.');
    if (session.state !== 'active' || !session.handle) throw new Error('Sandbox session is closing.');
    return session as ActiveSession;
  }

  async function destroy(sessionId: string, session: Session): Promise<void> {
    const { adapter: provider } = requireRuntime();
    const handle = session.handle;
    if (!handle) throw new Error('Sandbox session is unavailable.');
    session.state = 'closing';
    session.abort.abort(new Error('Sandbox session is closing.'));
    if (!session.destroyPromise) {
      const cleanupSignal = AbortSignal.timeout(SANDBOX_CLEANUP_TIMEOUT_MS);
      session.destroyPromise = runUntilAborted(cleanupSignal, () => provider.destroy(handle, cleanupSignal));
    }
    try {
      await session.destroyPromise;
      sessions.delete(sessionId);
    } catch (error) {
      session.destroyPromise = undefined;
      throw error;
    }
  }

  function assertUsable(session: ActiveSession, at: number): void {
    assertSandboxActive(session.handle, at);
    if (at - session.lastActivityAt >= session.request.limits.idleSeconds * 1000) {
      throw new Error('Sandbox session has expired.');
    }
  }

  return {
    async open(
      input: Omit<SandboxRequest, 'sandboxId'> & { sandboxId?: string },
      signal: AbortSignal,
      onProviderCreateStarted?: () => void | Promise<void>,
    ): Promise<WorkspaceSandboxOpenResult> {
      const { adapter: provider, sourceReader: reader, authorizer: canExecute } = requireRuntime();
      signal.throwIfAborted();
      const sessionId = input.sandboxId ?? crypto.randomUUID().toLowerCase();
      const request: SandboxRequest = { ...input, sandboxId: sessionId };
      assertSandboxRequest(request);
      await runUntilAborted(signal, () => canExecute.assertCanExecute(request.scope, signal));
      signal.throwIfAborted();
      if (request.source.contentType !== 'application/zip' || request.source.byteLength > request.limits.maxSourceBytes) {
        throw new Error('Workspace source archive exceeds the restore limit.');
      }
      const at = currentTime();
      for (const [existingId, existing] of sessions) {
        if (
          existing.request.scope.userId === request.scope.userId &&
          existing.state === 'active' &&
          existing.handle &&
          (at >= existing.handle.expiresAt ||
            (!existing.busy && at - existing.lastActivityAt >= existing.request.limits.idleSeconds * 1000))
        ) {
          await destroy(existingId, existing);
        }
      }
      const activeForUser = [...sessions.values()].filter(
        (session) => session.request.scope.userId === request.scope.userId,
      );
      if (activeForUser.length >= 1) throw new Error('A workspace sandbox is already active for this user.');

      if (sessions.has(sessionId)) throw new Error('Sandbox session identity is already in use.');

      const session: Session = {
        request,
        handle: null,
        state: 'opening',
        lastActivityAt: at,
        busy: true,
        abort: new AbortController(),
      };
      sessions.set(sessionId, session);
      try {
        const resolved = await runUntilAborted(signal, () =>
          reader.resolve(request.scope, request.source.revision.artifactId, signal),
        );
        if (!sameSource(request.source, resolved)) throw new Error('Pinned workspace source revision is unavailable.');
        if (resolved.byteLength > request.limits.maxSourceBytes) {
          throw new Error('Workspace source archive exceeds the restore limit.');
        }
        const bytes = await runUntilAborted(signal, () =>
          reader.read(resolved, request.limits.maxSourceBytes, signal),
        );
        await verifyArtifactBytes(resolved, bytes);
        assertWorkspaceSourceArchive(new Uint8Array(bytes), request.limits);
        if (bytes.byteLength !== request.source.byteLength) {
          throw new Error('Workspace source size does not match its pinned revision.');
        }
        // Membership or entitlement can change during source retrieval.
        await runUntilAborted(signal, () => canExecute.assertCanExecute(request.scope, signal));
        signal.throwIfAborted();
        // A durable dispatch journal may be written here. Never create until it commits.
        if (onProviderCreateStarted) await runUntilAborted(signal, async () => onProviderCreateStarted());
        signal.throwIfAborted();
        const creation = Promise.resolve().then(() => {
          signal.throwIfAborted();
          return provider.create(request, signal);
        });
        void creation.then((lateHandle) => {
          if (!signal.aborted) return;
          // A malformed response must never cause destruction of another session.
          try {
            assertSandboxHandle(request, provider, lateHandle);
          } catch {
            return;
          }
          const cleanupSignal = AbortSignal.timeout(SANDBOX_CLEANUP_TIMEOUT_MS);
          void runUntilAborted(cleanupSignal, () => provider.destroy(lateHandle, cleanupSignal)).catch(() => {});
        }, () => {});
        const handle = await runUntilAborted(signal, () => creation);
        assertSandboxHandle(request, provider, handle);
        session.handle = handle;
        assertSandboxActive(handle, currentTime());
        signal.throwIfAborted();
        if (handle.expiresAt > currentTime() + request.limits.sessionSeconds * 1000) {
          throw new Error('Sandbox session exceeds its configured lifetime.');
        }
        const restoreSignal = AbortSignal.any([
          signal, AbortSignal.timeout(Math.max(1, handle.expiresAt - currentTime())),
        ]);
        await runUntilAborted(restoreSignal, () =>
          provider.restore(handle, new Uint8Array(bytes), request.limits, restoreSignal),
        );
        restoreSignal.throwIfAborted();
        assertSandboxActive(handle, currentTime());
        signal.throwIfAborted();
        session.state = 'active';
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
      const { adapter: provider, authorizer: canExecute } = requireRuntime();
      await runUntilAborted(signal, () => canExecute.assertCanExecute(scope, signal));
      signal.throwIfAborted();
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
        const execution = provider.execute(session.handle, task, linked.signal);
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

    async startPrivatePreview(scope: SandboxScope, sessionId: string, signal: AbortSignal) {
      const { adapter: provider, authorizer: canExecute } = requireRuntime();
      if (!provider.startPrivatePreview) throw new Error('Private preview unavailable.');
      await runUntilAborted(signal, () => canExecute.assertCanExecute(scope, signal));
      signal.throwIfAborted();
      const session = ownedSession(scope, sessionId);
      if (session.busy) throw new Error('Sandbox session is busy.');
      assertUsable(session, currentTime());
      session.busy = true;
      try {
        const linked = AbortSignal.any([signal, session.abort.signal,
          AbortSignal.timeout(Math.min(30_000, Math.max(1, session.handle.expiresAt - currentTime())))]);
        const receipt = await runUntilAborted(linked, () => provider.startPrivatePreview!(session.handle, linked));
        linked.throwIfAborted();
        if (!Number.isSafeInteger(receipt.expiresAt) || receipt.expiresAt <= currentTime() ||
            receipt.expiresAt > session.handle.expiresAt || !Number.isInteger(receipt.port) ||
            receipt.port < 1024 || receipt.port > 65535) throw new Error('Private preview receipt invalid.');
        session.lastActivityAt = currentTime();
        return receipt;
      } finally { session.busy = false; }
    },

    async preview(
      scope: SandboxScope,
      sessionId: string,
      port: number,
      signal: AbortSignal,
    ) {
      const { adapter: provider, authorizer: canExecute } = requireRuntime();
      await runUntilAborted(signal, () => canExecute.assertCanExecute(scope, signal));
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
      const timeout = new AbortController();
      const timeoutMs = Math.min(15_000, Math.max(1, session.handle.expiresAt - at));
      const timer = setTimeout(
        () => timeout.abort(new DOMException('Sandbox preview timed out.', 'TimeoutError')),
        timeoutMs,
      );
      const linked = linkSignals(signal, session.abort.signal, timeout.signal);
      const aborted = waitForAbort(linked.signal);
      try {
        const previewPromise = provider.preview(session.handle, port, linked.signal);
        const preview = await Promise.race([previewPromise, aborted.promise]);
        const url = new URL(preview.url);
        if (url.search || url.hash) throw new Error('Sandbox preview URL must not carry credentials.');
        assertSandboxPreview(session.handle, preview, previewOrigin.origin, currentTime());
        session.lastActivityAt = currentTime();
        return preview;
      } catch (error) {
        if (timeout.signal.aborted) {
          await destroy(sessionId, session);
          throw new Error('Sandbox preview timed out.');
        }
        if (signal.aborted || session.abort.signal.aborted) await destroy(sessionId, session);
        throw error;
      } finally {
        clearTimeout(timer);
        linked.dispose();
        aborted.dispose();
        session.busy = false;
      }
    },

    async close(scope: SandboxScope, sessionId: string): Promise<boolean> {
      requireRuntime();
      const session = sessions.get(sessionId);
      if (!session || !sameScope(scope, session.request.scope) || session.state === 'opening') return false;
      await destroy(sessionId, session);
      return true;
    },

    async reapExpired(): Promise<number> {
      requireRuntime();
      const at = currentTime();
      let cleaned = 0;
      for (const [sessionId, session] of sessions) {
        if (session.state === 'opening' || !session.handle) continue;
        if (session.state === 'closing' || at >= session.handle.expiresAt ||
            (!session.busy && at - session.lastActivityAt >= session.request.limits.idleSeconds * 1000)) {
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

