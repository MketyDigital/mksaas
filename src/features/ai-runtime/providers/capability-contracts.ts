import { z } from 'zod';

// Provider-neutral contracts for new shared capabilities. Server-only admission,
// durable reservations, actual transport and artifact access are separate gates.
// Never use a client-provided route or scope as authority.
export const capabilitySchema = z.enum([
  'language', 'web-search', 'image', 'speech-synthesis', 'transcription', 'video-analysis',
]);
export type SharedAiCapability = z.infer<typeof capabilitySchema>;

export const productSchema = z.enum(['ai-workspace', 'studio', 'factsport-tv']);
export type SharedAiProduct = z.infer<typeof productSchema>;

const identifier = z.string().trim().min(1).max(200);
const text = z.string().trim().min(1).max(100_000);
const artifactId = identifier.regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);
const scopeSchema = z.object({
  product: productSchema,
  tenantId: identifier,
  projectId: identifier,
  idempotencyKey: identifier,
}).strict();

export const capabilityRequestSchema = z.discriminatedUnion('capability', [
  z.object({
    capability: z.literal('language'),
    scope: scopeSchema,
    messages: z.array(z.object({
      role: z.enum(['system', 'user', 'assistant']),
      content: text,
    }).strict()).min(1).max(100),
    maxOutputTokens: z.number().int().positive().max(100_000),
    search: z.enum(['off', 'native', 'separate']),
  }).strict(),
  z.object({
    capability: z.literal('web-search'),
    scope: scopeSchema,
    query: z.string().trim().min(1).max(2000),
    limit: z.number().int().min(1).max(20),
  }).strict(),
  z.object({
    capability: z.literal('image'),
    scope: scopeSchema,
    prompt: text,
    referenceArtifactIds: z.array(artifactId).max(8),
    aspectRatio: z.enum(['1:1', '3:2', '2:3', '16:9', '9:16']),
  }).strict(),
  z.object({
    capability: z.literal('speech-synthesis'),
    scope: scopeSchema,
    text,
    voice: identifier,
    locale: z.string().min(2).max(35),
    format: z.enum(['wav', 'mp3']),
  }).strict(),
  z.object({
    capability: z.literal('transcription'),
    scope: scopeSchema,
    artifactId,
    locale: z.string().min(2).max(35).optional(),
  }).strict(),
  z.object({
    capability: z.literal('video-analysis'),
    scope: scopeSchema,
    artifactId,
  }).strict(),
]);

export type SharedCapabilityRequest = z.infer<typeof capabilityRequestSchema>;

export type CapabilityRoute = {
  id: string;
  provider: string;
  deployment: string;
  version: string;
  capability: SharedAiCapability;
  allowedProducts: readonly SharedAiProduct[];
  enabled: boolean;
  billingClass: 'azure-direct' | 'external' | 'byok' | 'fixture';
  nativeSearch?: boolean;
};

export type CapabilityUsage =
  | { status: 'reported'; units: ReadonlyArray<{ meter: string; quantity: string }> }
  | { status: 'unknown' };

export type CapabilityReceipt = {
  routeId: string;
  provider: string;
  deployment: string;
  version: string;
  providerRequestId?: string;
  usage: CapabilityUsage;
};

export type SourceCitation = { url: string; title?: string };
export type TimedText = { startMs: number; endMs: number; text: string };

export type SharedCapabilityOutput =
  | { capability: 'language'; text: string; citations: SourceCitation[] }
  | { capability: 'web-search'; results: Array<SourceCitation & { snippet?: string }> }
  | { capability: 'image' | 'speech-synthesis'; artifactIds: string[] }
  | { capability: 'transcription'; text: string; segments: TimedText[] }
  | { capability: 'video-analysis'; transcript: TimedText[]; insightsArtifactId: string };

export type CapabilityProgress = { type: 'text'; text: string } | { type: 'search'; status: 'searching' | 'completed' };

export type SharedCapabilityResult = {
  output: SharedCapabilityOutput;
  receipt: CapabilityReceipt;
};

// A transport adapter consumes an already admitted request. Its caller is
// responsible for validating the tenant/project/artifact permissions, reserving
// spend, recording receipts, resolving unknown outcomes and enforcing timeouts.
export interface SharedCapabilityAdapter {
  readonly route: CapabilityRoute;
  execute(request: SharedCapabilityRequest, signal: AbortSignal, progress?: (event: CapabilityProgress) => void): Promise<SharedCapabilityResult>;
}

// Pure offline preflight only, NOT authorization, payment or provider execution.
// No implicit fallback: a server resolver must choose the exact approved route.
export function assertCapabilityRoute(
  request: SharedCapabilityRequest,
  route: CapabilityRoute,
  policy: { sponsoredOnly: boolean; testFixtureAllowed: boolean },
): void {
  if (!route.enabled || !route.id.trim() || !route.provider.trim() ||
      !route.deployment.trim() || !route.version.trim()) {
    throw new Error('Capability route is unavailable.');
  }
  if (route.capability !== request.capability ||
      !route.allowedProducts.includes(request.scope.product)) {
    throw new Error('Capability route is not permitted for this product.');
  }
  if (route.billingClass === 'fixture' && !policy.testFixtureAllowed) {
    throw new Error('Fixture capability routes are not permitted.');
  }
  if (policy.sponsoredOnly && route.billingClass !== 'azure-direct') {
    throw new Error('Capability route is not approved for sponsored usage.');
  }
  if (request.capability === 'language' && request.search === 'native' && !route.nativeSearch) {
    throw new Error('Native search is not enabled for this deployment.');
  }
}
