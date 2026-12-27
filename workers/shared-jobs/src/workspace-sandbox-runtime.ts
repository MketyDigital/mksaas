import { endpointForRegion, SandboxGroupClient } from '@azure/containerapps-sandbox';
import { ManagedIdentityCredential } from '@azure/identity';

import { composeAzureWorkspaceSandboxSdkRuntime } from '@/features/projects/workspaces/ai/workspace-sandbox-azure-composition';
import type { Database } from '@/shared/db';
import { createAzureSandboxNativeControl } from '@/shared/sandbox/azure-sandbox-native-control';
import { validSandboxIdentity, workspaceSandboxNativeSettings } from '@/shared/sandbox/azure-sandbox-runtime-config';

/** No provider calls during construction. Real native read-back and accepted
 * configuration are mandatory at use time. Cleanup is independent of admission. */
export function configuredWorkspaceSandboxRuntime(database: Database) {
  if (process.env.MKETY_WORKSPACE_SANDBOX_NATIVE_RUNTIME_ENABLED !== 'true') return undefined;
  const env = process.env;
  const { subscriptionId, resourceGroup, group, region, diskImage, imageDigest, groupSha256, origins, allowPackageRegistries } =
    workspaceSandboxNativeSettings(env);
  const executionId = env.MKETY_WORKSPACE_SANDBOX_EXECUTION_CLIENT_ID ?? '';
  const cleanupId = env.MKETY_WORKSPACE_SANDBOX_CLEANUP_CLIENT_ID ?? '';
  if (!validSandboxIdentity(executionId) || !validSandboxIdentity(cleanupId) ||
      executionId.toLowerCase() === cleanupId.toLowerCase()) {
    throw new Error('Native workspace sandbox identities unavailable.');
  }
  const execution = new ManagedIdentityCredential({ clientId: executionId });
  const cleanup = new ManagedIdentityCredential({ clientId: cleanupId });
  const endpoint = endpointForRegion(region);
  const client = new SandboxGroupClient(execution, endpoint, subscriptionId, resourceGroup, group,
    { retryOptions: { maxRetries: 0 } });
  const cleanupClient = new SandboxGroupClient(cleanup, endpoint, subscriptionId, resourceGroup, group,
    { retryOptions: { maxRetries: 0 } });
  const control = createAzureSandboxNativeControl({
    reader: cleanupClient, subscriptionId, resourceGroup, group, region, groupSha256, diskImage, imageDigest, allowPackageRegistries,
    async getManagementToken(signal) {
      const token = await cleanup.getToken('https://management.azure.com/.default', { abortSignal: signal });
      if (!token?.token) throw new Error('Native sandbox management identity unavailable.');
      return token.token;
    },
  });
  return composeAzureWorkspaceSandboxSdkRuntime(database, { client, cleanupClient, control, diskImage, allowPackageRegistries }, origins);
}
