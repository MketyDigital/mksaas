import { endpointForRegion, SandboxGroupClient } from '@azure/containerapps-sandbox';
import { ManagedIdentityCredential } from '@azure/identity';

import { composeAzureWorkspaceSandboxSdkRuntime } from '@/features/projects/workspaces/ai/workspace-sandbox-azure-composition';
import type { Database } from '@/shared/db';
import { createAzureSandboxNativeControl } from '@/shared/sandbox/azure-sandbox-native-control';
import { assertWorkspacePreviewOrigins } from '@/shared/sandbox/workspace-preview-origin';

const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const subscription = '693b87c2-606b-4cd5-8ebb-3b8f36a1a9ad';

/** No provider calls during construction. Real native read-back and accepted
 * configuration are mandatory at use time. Cleanup is independent of admission. */
export function configuredWorkspaceSandboxRuntime(database: Database) {
  if (process.env.MKETY_WORKSPACE_SANDBOX_NATIVE_RUNTIME_ENABLED !== 'true') return undefined;
  const env = process.env;
  const subscriptionId = env.MKETY_WORKSPACE_SANDBOX_SUBSCRIPTION_ID ?? '';
  const resourceGroup = env.MKETY_WORKSPACE_SANDBOX_RESOURCE_GROUP ?? '';
  const group = env.MKETY_WORKSPACE_SANDBOX_GROUP ?? '';
  const region = env.MKETY_WORKSPACE_SANDBOX_REGION ?? '';
  const diskImage = env.MKETY_WORKSPACE_SANDBOX_DISK_ID ?? '';
  const imageDigest = env.MKETY_WORKSPACE_SANDBOX_IMAGE_DIGEST ?? '';
  const groupSha256 = env.MKETY_WORKSPACE_SANDBOX_GROUP_SHA256 ?? '';
  const executionId = env.MKETY_WORKSPACE_SANDBOX_EXECUTION_CLIENT_ID ?? '';
  const cleanupId = env.MKETY_WORKSPACE_SANDBOX_CLEANUP_CLIENT_ID ?? '';
  const evidence = env.MKETY_WORKSPACE_SANDBOX_RUNTIME_ACCEPTANCE_REF ?? '';
  if (subscriptionId !== subscription || !id.test(executionId) || !id.test(cleanupId) ||
      executionId.toLowerCase() === cleanupId.toLowerCase() ||
      !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(evidence) ||
      !/^[A-Za-z0-9_-]{1,90}$/.test(resourceGroup) || !/^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/.test(group) ||
      !/^[a-z0-9]{2,32}$/.test(region) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(diskImage) ||
      !/^sha256:[a-f0-9]{64}$/.test(imageDigest) || !/^[a-f0-9]{64}$/.test(groupSha256)) {
    throw new Error('Native workspace sandbox runtime configuration unavailable.');
  }
  const origins = { previewDomain: env.MKETY_WORKSPACE_PREVIEW_DOMAIN ?? '',
    platformOrigin: env.MKETY_WORKSPACE_PREVIEW_PLATFORM_ORIGIN ?? '' };
  assertWorkspacePreviewOrigins(origins);
  const execution = new ManagedIdentityCredential({ clientId: executionId });
  const cleanup = new ManagedIdentityCredential({ clientId: cleanupId });
  const endpoint = endpointForRegion(region);
  const client = new SandboxGroupClient(execution, endpoint, subscriptionId, resourceGroup, group,
    { retryOptions: { maxRetries: 0 } });
  const cleanupClient = new SandboxGroupClient(cleanup, endpoint, subscriptionId, resourceGroup, group,
    { retryOptions: { maxRetries: 0 } });
  const control = createAzureSandboxNativeControl({
    reader: cleanupClient, subscriptionId, resourceGroup, group, region, groupSha256, diskImage, imageDigest,
    async getManagementToken(signal) {
      const token = await cleanup.getToken('https://management.azure.com/.default', { abortSignal: signal });
      if (!token?.token) throw new Error('Native sandbox management identity unavailable.');
      return token.token;
    },
  });
  return composeAzureWorkspaceSandboxSdkRuntime(database, { client, cleanupClient, control, diskImage }, origins);
}
