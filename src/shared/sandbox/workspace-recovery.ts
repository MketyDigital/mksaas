import { assertSandboxRequest, type SandboxRequest } from './contracts';

/**
 * Recovery must revoke the ID even if creation is still in flight. A provider
 * must confirm that no session or preview can subsequently appear for it.
 * Implementations must never create a sandbox as part of recovery.
 */
export interface WorkspaceSandboxRecoveryProvider {
  readonly provider: string;
  readonly version: string;
  revoke(request: SandboxRequest, signal: AbortSignal): Promise<void>;
}

export async function recoverWorkspaceSandbox(
  request: SandboxRequest,
  identity: { provider: string; version: string },
  adapter: WorkspaceSandboxRecoveryProvider,
  signal: AbortSignal,
): Promise<void> {
  assertSandboxRequest(request);
  if (adapter.provider !== identity.provider || adapter.version !== identity.version) {
    throw new Error('Sandbox recovery provider does not match the recorded session.');
  }
  signal.throwIfAborted();
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error('Sandbox recovery timed out.')), 15_000);
  const linked = AbortSignal.any([signal, timeout.signal]);
  let onAbort: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(linked.reason ?? new Error('Sandbox recovery cancelled.'));
      linked.addEventListener('abort', onAbort, { once: true });
    });
    await Promise.race([Promise.resolve().then(() => {
      linked.throwIfAborted();
      return adapter.revoke(request, linked);
    }), aborted]);
    linked.throwIfAborted();
  } finally {
    clearTimeout(timer);
    if (onAbort) linked.removeEventListener('abort', onAbort);
  }
}
