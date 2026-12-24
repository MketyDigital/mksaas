import type { Database } from '@/shared/db';
import {
  AZURE_WORKSPACE_SANDBOX_PROVIDER, AZURE_WORKSPACE_SANDBOX_VERSION,
  createAzureWorkspaceSandboxAdapter, type AzureWorkspaceSandboxTransport,
} from '@/shared/sandbox/azure-workspace-sandbox';

import { createWorkspaceSandboxNativeAllocationStore } from './workspace-sandbox-native-allocation';
import { createWorkspaceSandboxWorkerDependencies } from './workspace-sandbox-worker-dependencies';

/** Explicit offline composition. The same adapter must be registered for both
 * dispatch and recovery. No environment-only activation or automatic provisioning.
 */
export function composeAzureWorkspaceSandboxWorker(
  database: Database,
  transport: AzureWorkspaceSandboxTransport,
  expectedPreviewOrigin: string,
) {
  const allocation = createWorkspaceSandboxNativeAllocationStore(database, {
    provider: AZURE_WORKSPACE_SANDBOX_PROVIDER, version: AZURE_WORKSPACE_SANDBOX_VERSION,
  });
  const adapter = createAzureWorkspaceSandboxAdapter({ allocation, transport });
  return {
    dependencies: createWorkspaceSandboxWorkerDependencies(database, { adapter, expectedPreviewOrigin }),
    recoveryProviders: [adapter] as const,
  };
}
