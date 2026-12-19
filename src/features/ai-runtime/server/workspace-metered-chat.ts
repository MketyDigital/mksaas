import { z } from 'zod';

import { resolveWorkspaceFoundryConnection } from './provider-connections';
import { createWorkspaceCapabilityAdmission } from './workspace-capability-admission';
import type { CapabilityProgress, CapabilityRoute } from '../providers/capability-contracts';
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
  // Accept a legacy policy field for compatibility; no automatic spending stop.
  dailyProviderLimitUsdMicros: z.string().optional(),
  input: meter, cachedInput: meter, output: meter,
  nativeSearch: meter.extend({ maxRequests: z.number().int().min(1).max(10) }).optional(),
});

export function readMeteredChatSettings() {
  const raw = process.env.MKETY_WORKSPACE_METERED_LANGUAGE_POLICY;
  if (process.env.MKETY_WORKSPACE_METERED_CHAT_ENABLED !== 'true' || !raw) return null;
  try {
    return settingsSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function getWorkspaceMeteredChatOptions() {
  const settings = readMeteredChatSettings();
  return settings ? { nativeSearch: Boolean(settings.nativeSearch),
    ...(process.env.MKETY_WORKSPACE_METERED_STREAM_ENABLED === 'true' ? { streaming: true,
      ...(process.env.MKETY_WORKSPACE_METERED_TOOLS_ENABLED === 'true' ? { tools: true } : {}) } : {}) } : null;
}

export async function runWorkspaceMeteredChat(input: {
  tenantId: string;
  projectId: string;
  operationKey: string;
  system: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  nativeSearch: boolean;
  signal: AbortSignal;
  progress?: (event: CapabilityProgress) => void;
  authorize?(): Promise<void>;
}) {
  const settings = readMeteredChatSettings();
  if (!settings || (input.progress && process.env.MKETY_WORKSPACE_METERED_STREAM_ENABLED !== 'true')) throw new Error('Workspace metered chat is unavailable.');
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
    scope, routeId: route.id, billingMode: 'managed', signal: input.signal, progress: input.progress,
    request: {
      capability: 'language', scope: { ...scope, idempotencyKey: input.operationKey },
      messages: [{ role: 'system', content: input.system }, ...input.messages],
      maxOutputTokens: 1200, search: input.nativeSearch ? 'native' : 'off',
    },
    resolve: async () => adapter,
    admit: createWorkspaceCapabilityAdmission({
      tenantId: input.tenantId, projectId: input.projectId, routeId: route.id, tariff: settings, authorize: input.authorize,
    }),
  });
  if (output.capability !== 'language') throw new Error('Workspace language output is unavailable.');
  return { answer: output.text, citations: output.citations };
}
