import { z } from 'zod';

import { readSharedCapabilityProviderLimit } from '@/shared/infrastructure/shared-capability-provider-budget';

import { resolveWorkspaceFoundryConnection } from './provider-connections';
import { createWorkspaceCapabilityAdmission } from './workspace-capability-admission';
import type { CapabilityRoute } from '../providers/capability-contracts';
import { executeScopedCapability } from '../providers/capability-runtime';
import { createFoundryLanguageCapability } from '../providers/capability-transports';

const identifier = z.string().trim().min(1).max(100);
const rate = z.string().regex(/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,12})?$/);
const meter = z.strictObject({ credits: rate, usdMicros: rate });
const settingsSchema = z.strictObject({
  connectionId: z.uuid(),
  deployment: identifier,
  version: identifier,
  rateVersion: identifier,
  dailyProviderLimitUsdMicros: z.string().regex(/^[1-9][0-9]{0,15}$/),
  input: meter, cachedInput: meter, output: meter,
  nativeSearch: meter.extend({ maxRequests: z.number().int().min(1).max(10) }).optional(),
});

function readMeteredChatSettings() {
  const raw = process.env.MKETY_WORKSPACE_METERED_LANGUAGE_POLICY;
  if (process.env.MKETY_WORKSPACE_METERED_CHAT_ENABLED !== 'true' || !raw || readSharedCapabilityProviderLimit() === null) return null;
  try {
    return settingsSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function getWorkspaceMeteredChatOptions() {
  const settings = readMeteredChatSettings();
  return settings ? { nativeSearch: Boolean(settings.nativeSearch) } : null;
}

export async function runWorkspaceMeteredChat(input: {
  tenantId: string;
  projectId: string;
  operationKey: string;
  system: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  nativeSearch: boolean;
  signal: AbortSignal;
}) {
  const settings = readMeteredChatSettings();
  if (!settings) throw new Error('Workspace metered chat is unavailable.');
  if (input.nativeSearch && !settings.nativeSearch) throw new Error('Workspace native search is unavailable.');
  const connection = await resolveWorkspaceFoundryConnection();
  if (connection.id !== settings.connectionId || connection.deployment !== settings.deployment) {
    throw new Error('Workspace route does not match its approved pricing.');
  }
  const route: CapabilityRoute = {
    id: connection.id, provider: 'azure-openai', deployment: settings.deployment, version: settings.version,
    capability: 'language', allowedProducts: ['ai-workspace'], enabled: true, billingClass: 'azure-direct',
    nativeSearch: Boolean(settings.nativeSearch),
  };
  const scope = { product: 'ai-workspace' as const, tenantId: input.tenantId, projectId: input.projectId };
  const adapter = createFoundryLanguageCapability(route, {
    ...connection, maxSearchRequests: settings.nativeSearch?.maxRequests,
  });
  const { output } = await executeScopedCapability({
    scope, routeId: route.id, billingMode: 'managed', signal: input.signal,
    request: {
      capability: 'language', scope: { ...scope, idempotencyKey: input.operationKey },
      messages: [{ role: 'system', content: input.system }, ...input.messages],
      maxOutputTokens: 1200, search: input.nativeSearch ? 'native' : 'off',
    },
    resolve: async () => adapter,
    admit: createWorkspaceCapabilityAdmission({
      tenantId: input.tenantId, projectId: input.projectId, routeId: route.id, tariff: settings,
      dailyProviderLimitUsdMicros: BigInt(settings.dailyProviderLimitUsdMicros),
    }),
  });
  if (output.capability !== 'language') throw new Error('Workspace language output is unavailable.');
  return { answer: output.text, citations: output.citations };
}
