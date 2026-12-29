import type { SandboxGroupClient } from '@azure/containerapps-sandbox';

import type { Database } from '@/shared/db';
import { createAzureSandboxSdkTransport } from '@/shared/sandbox/azure-sandbox-sdk-transport';
import type { WorkspacePreviewOrigins } from '@/shared/sandbox/workspace-preview-origin';
import {
  AZURE_WORKSPACE_SANDBOX_PROVIDER, AZURE_WORKSPACE_SANDBOX_VERSION,
  type AzureWorkspaceSandboxTransport, createAzureWorkspaceSandboxAdapter,
} from '@/shared/sandbox/azure-workspace-sandbox';

import { createWorkspaceSandboxNativeAllocationStore } from './workspace-sandbox-native-allocation';
import { composeWorkspaceSandboxPreviewHost } from './workspace-sandbox-preview-host';
import { createWorkspaceSandboxWorkerDependencies } from './workspace-sandbox-worker-dependencies';

/** Explicit offline composition. The same adapter must be registered for both
 * dispatch and recovery. No environment-only activation or automatic provisioning.
 */
export function composeAzureWorkspaceSandboxWorker(
  database: Database,
  transport: AzureWorkspaceSandboxTransport,
  expectedPreviewOrigin: string,
  allowPackageRegistries = false,
) {
  const allocation = createWorkspaceSandboxNativeAllocationStore(database, {
    provider: AZURE_WORKSPACE_SANDBOX_PROVIDER, version: AZURE_WORKSPACE_SANDBOX_VERSION,
  });
  const adapter = createAzureWorkspaceSandboxAdapter({ allocation, transport, allowPackageRegistries });
  return {
    dependencies: process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED === 'true'
      ? createWorkspaceSandboxWorkerDependencies(database, { adapter, expectedPreviewOrigin }) : undefined,
    recoveryProviders: [adapter] as const,
  };
}

/** Explicit SDK runtime composition, to be used only after the pinned SDK,
 * control evidence and guest image are independently accepted. The real pinned
 * SDK is checked at this boundary without constructing a client. Recovery remains
 * registered when task admission is disabled.
 */
export function composeAzureWorkspaceSandboxSdkRuntime(
  database: Database,
  options: Omit<Parameters<typeof createAzureSandboxSdkTransport>[0], 'client' | 'cleanupClient'> & {
    client: SandboxGroupClient;
    cleanupClient: { sandboxes: Pick<SandboxGroupClient['sandboxes'], 'delete'> };
  },
  origins: WorkspacePreviewOrigins,
) {
  const { transport, ingress } = createAzureSandboxSdkTransport(options);
  const worker = composeAzureWorkspaceSandboxWorker(database, transport, origins.platformOrigin, options.allowPackageRegistries);
  return { ...worker, previewHost: composeWorkspaceSandboxPreviewHost(database, origins, ingress) };
}
