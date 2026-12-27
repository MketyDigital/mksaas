import { endpointForRegion, SandboxGroupClient } from '@azure/containerapps-sandbox';
import { ManagedIdentityCredential } from '@azure/identity';

import { composeWorkspaceSandboxPreviewHost } from '@/features/projects/workspaces/ai/workspace-sandbox-preview-host';
import { db } from '@/shared/db/cloudflare';
import { withRequestDatabase } from '@/shared/db/request';
import { createAzureSandboxNativeControl } from '@/shared/sandbox/azure-sandbox-native-control';
import { validSandboxIdentity, workspaceSandboxNativeSettings } from '@/shared/sandbox/azure-sandbox-runtime-config';
import { createAzureSandboxPrivateIngress } from '@/shared/sandbox/azure-sandbox-sdk-transport';

/** This deployment has no execution, cleanup, storage or queue credential.
 * Its Azure role must grant only group/image read, exact sandbox read and
 * private port-forward. The database role is separately limited. */
export function configuredWorkspacePreviewRuntime() {
  const env = process.env;
  if (env.MKETY_WORKSPACE_PREVIEW_HOST_ENABLED !== 'true') return undefined;
  if (env.MKETY_WORKSPACE_PREVIEW_TRUSTED_TLS_INGRESS !== 'true' ||
      env.MKETY_WORKSPACE_SANDBOX_PREVIEW_ENABLED !== 'true' ||
      env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED !== 'true' || !env.DATABASE_URL) {
    throw new Error('Workspace preview host configuration unavailable.');
  }
  const settings = workspaceSandboxNativeSettings(env);
  const identity = env.MKETY_WORKSPACE_PREVIEW_CLIENT_ID ?? '';
  const execution = env.MKETY_WORKSPACE_SANDBOX_EXECUTION_CLIENT_ID ?? '';
  const cleanup = env.MKETY_WORKSPACE_SANDBOX_CLEANUP_CLIENT_ID ?? '';
  if (!validSandboxIdentity(identity) || !validSandboxIdentity(execution) || !validSandboxIdentity(cleanup) ||
      new Set([identity, execution, cleanup].map(value => value.toLowerCase())).size !== 3) {
    throw new Error('Workspace preview identity unavailable.');
  }
  const credential = new ManagedIdentityCredential({ clientId: identity });
  const client = new SandboxGroupClient(credential, endpointForRegion(settings.region), settings.subscriptionId,
    settings.resourceGroup, settings.group, { retryOptions: { maxRetries: 0 } });
  const control = createAzureSandboxNativeControl({
    ...settings, reader: client,
    async getManagementToken(signal) {
      const token = await credential.getToken('https://management.azure.com/.default', { abortSignal: signal });
      if (!token?.token) throw new Error('Preview management identity unavailable.');
      return token.token;
    },
  });
  const ingress = createAzureSandboxPrivateIngress({ client, control });
  const host = composeWorkspaceSandboxPreviewHost(db, settings.origins, ingress);
  return { origins: settings.origins, handle: (request: Request) => withRequestDatabase(() => host(request)) };
}
