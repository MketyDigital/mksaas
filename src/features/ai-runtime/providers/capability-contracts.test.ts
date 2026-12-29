import {
  assertCapabilityRoute,
  capabilityRequestSchema,
  type CapabilityRoute,
  type SharedCapabilityAdapter,
  type SharedCapabilityRequest,
} from './capability-contracts';

const scope = {
  product: 'ai-workspace' as const,
  tenantId: 'tenant-a',
  projectId: 'project-a',
  idempotencyKey: 'job-a',
};
const request = capabilityRequestSchema.parse({
  capability: 'language', scope,
  messages: [{ role: 'user', content: 'Explain this project.' }],
  maxOutputTokens: 500, search: 'native',
});
const route: CapabilityRoute = {
  id: 'foundry-test-route', provider: 'azure-openai', deployment: 'sol-deployment',
  version: 'pinned-test-version', capability: 'language',
  allowedProducts: ['ai-workspace'], enabled: true,
  billingClass: 'azure-direct', nativeSearch: true,
};
const policy = { sponsoredOnly: true, testFixtureAllowed: false };

describe('Shared capability contracts (offline only)', () => {
  it('validates all six capability request shapes', () => {
    const examples = [
      request,
      { capability: 'web-search', scope, query: 'official documentation', limit: 5 },
      { capability: 'image', scope, prompt: 'Artwork', referenceArtifactIds: [], aspectRatio: '1:1' },
      { capability: 'speech-synthesis', scope, text: 'Approved narration', voice: 'voice-a', locale: 'en-GB', format: 'wav' },
      { capability: 'transcription', scope, artifactId: 'audio-a' },
      { capability: 'video-analysis', scope, artifactId: 'video-a' },
    ];
    for (const example of examples) expect(capabilityRequestSchema.safeParse(example).success).toBe(true);
  });

  it('rejects external media URLs, secret fields and unbounded inputs', () => {
    expect(capabilityRequestSchema.safeParse({
      capability: 'video-analysis', scope, artifactId: 'https://example.com/video.mp4',
    }).success).toBe(false);
    expect(capabilityRequestSchema.safeParse({ ...request, apiKey: 'not-allowed' }).success).toBe(false);
    expect(capabilityRequestSchema.safeParse({ ...request, maxOutputTokens: 0 }).success).toBe(false);
  });

  it('fails closed for disabled, wrong-product, wrong-capability and non-sponsored routes', () => {
    expect(() => assertCapabilityRoute(request, route, policy)).not.toThrow();
    for (const candidate of [
      { ...route, enabled: false },
      { ...route, allowedProducts: ['studio'] as const },
      { ...route, capability: 'image' as const },
      { ...route, billingClass: 'external' as const },
      { ...route, billingClass: 'fixture' as const },
      { ...route, nativeSearch: false },
    ]) expect(() => assertCapabilityRoute(request, candidate, policy)).toThrow();
  });

  it('allows swapping a compatible fixture adapter without changing the request and preserves receipt identity', async () => {
    function fixture(id: string): SharedCapabilityAdapter {
      const selected = { ...route, id, provider: id, billingClass: 'fixture' as const };
      return {
        route: selected,
        async execute(_request: SharedCapabilityRequest) {
          return {
            output: { capability: 'language', text: 'Offline fixture', citations: [] },
            receipt: {
              routeId: selected.id, provider: selected.provider,
              deployment: selected.deployment, version: selected.version,
              usage: { status: 'unknown' },
            },
          };
        },
      };
    }
    const fixturePolicy = { sponsoredOnly: false, testFixtureAllowed: true };
    const controller = new AbortController();
    for (const adapter of [fixture('fixture-a'), fixture('fixture-b')]) {
      assertCapabilityRoute(request, adapter.route, fixturePolicy);
      const result = await adapter.execute(request, controller.signal);
      expect(result.output.capability).toBe('language');
      expect(result.receipt.routeId).toBe(adapter.route.id);
      expect(result.receipt.usage).toEqual({ status: 'unknown' });
    }
  });
});
