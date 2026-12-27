import { z } from 'zod';

import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';
import { createAzureVideoIndexerTransport, type VideoIndexerMedia } from '@/shared/media/video-indexer-transport';

import { createAzureVideoIndexerAccessTokenProvider } from './studio-video-indexer-credentials';

const disabledSchema = z.object({ enabled: z.literal(false) }).passthrough();
export const studioIndexerConfigSchema = z.strictObject({
  enabled: z.literal(true),
  location: z.string().min(1).max(40),
  accountId: z.uuid(),
  subscriptionId: z.uuid(),
  resourceGroup: z.string().regex(/^[A-Za-z0-9_.()-]{1,90}$/),
  accountName: z.string().regex(/^[A-Za-z0-9-]{3,50}$/),
  clientId: z.uuid().optional(),
});
/** Builds the server-only Indexer transport only behind an explicit feature
 * flag. Disabled deployments need no Azure Indexer configuration and cannot
 * create provider tokens or dispatch work.
 */
export function createStudioVideoIndexerRuntime(rawConfig: unknown, dependencies: {
  readSource(scope: VideoIndexScope, signal: AbortSignal): Promise<VideoIndexerMedia>;
  managedSourceStorage?: Parameters<typeof createAzureVideoIndexerTransport>[0]['managedSourceStorage'];
  getManagementToken?(signal: AbortSignal): Promise<string>;
  fetcher?: typeof fetch;
}) {
  const disabled = disabledSchema.safeParse(rawConfig);
  if (disabled.success) return null;
  const config = studioIndexerConfigSchema.parse(rawConfig);
  const getAccessToken = createAzureVideoIndexerAccessTokenProvider({
    subscriptionId: config.subscriptionId,
    resourceGroup: config.resourceGroup,
    accountName: config.accountName,
    ...(config.clientId ? { clientId: config.clientId } : {}),
  }, {
    ...(dependencies.getManagementToken ? { getManagementToken: dependencies.getManagementToken } : {}),
    ...(dependencies.fetcher ? { fetcher: dependencies.fetcher } : {}),
  });
  return createAzureVideoIndexerTransport({
    location: config.location,
    accountId: config.accountId,
    getAccessToken,
    readSource: dependencies.readSource,
    managedSourceStorage: dependencies.managedSourceStorage,
    ...(dependencies.fetcher ? { fetcher: dependencies.fetcher } : {}),
  });
}
