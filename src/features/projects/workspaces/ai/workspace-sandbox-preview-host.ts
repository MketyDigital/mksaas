import type { Database } from '@/shared/db';
import { createWorkspacePreviewHost } from '@/shared/sandbox/workspace-preview-host';
import type { WorkspacePreviewOrigins } from '@/shared/sandbox/workspace-preview-origin';
import type { WorkspacePreviewLease } from '@/shared/sandbox/workspace-preview-gateway';

import { createWorkspaceSandboxPreviewStore } from './workspace-sandbox-preview-store';
import { createWorkspaceSandboxAuthorizer } from './workspace-sandbox-worker-dependencies';

export interface WorkspacePrivateIngressReader {
  readonly provider: string;
  readonly version: string;
  /** Resolve only the recorded native ID in the reviewed private sandbox group.
   * Do not allow redirects, user-specified hosts, or forward browser headers.
   */
  read(target: { nativeId: string; port: number }, path: string, method: 'GET' | 'HEAD', signal: AbortSignal): Promise<Response>;
}

/** Dedicated host composition, never mount on the platform application host. */
export function composeWorkspaceSandboxPreviewHost(database: Database, origins: WorkspacePreviewOrigins,
  ingress: WorkspacePrivateIngressReader) {
  const store = createWorkspaceSandboxPreviewStore(database);
  const authorizer = createWorkspaceSandboxAuthorizer(database);
  async function authorize(scope: WorkspacePreviewLease['scope'], signal: AbortSignal) {
    if (process.env.MKETY_WORKSPACE_SANDBOX_PREVIEW_ENABLED !== 'true') throw new Error('Preview disabled.');
    await authorizer.assertCanExecute(scope, signal);
  }
  return createWorkspacePreviewHost({ ...origins, dependencies: {
    async exchange(id, code, signal) {
      signal.throwIfAborted();
      return store.exchange(id, code);
    },
    async authenticateCredential(id, credential, signal) {
      signal.throwIfAborted();
      return store.authenticate(id, credential);
    },
    async findLease(id, scope, signal) {
      signal.throwIfAborted();
      return store.findLease({ ...scope, sessionId: id });
    },
    assertCanPreview: authorize,
    async read(lease, path, method, signal) {
      signal.throwIfAborted();
      if (lease.provider !== ingress.provider || lease.providerVersion !== ingress.version) {
        throw new Error('Preview ingress provider unavailable.');
      }
      const target = await store.resolveIngress(lease);
      if (!target) throw new Error('Preview ingress unavailable.');
      signal.throwIfAborted();
      return ingress.read(target, path, method, signal);
    },
  } });
}
