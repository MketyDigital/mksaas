/** @jest-environment node */
import { executeScopedCapability } from './capability-runtime';
import { createFoundryLanguageCapability } from './capability-transports';

const scope = { product: 'ai-workspace' as const, tenantId: 'tenant', projectId: 'project' };
const route = { id: 'route', provider: 'azure-openai', deployment: 'model', version: 'v1', capability: 'language' as const,
  allowedProducts: ['ai-workspace' as const], enabled: true, billingClass: 'azure-direct' as const, nativeSearch: true };
const request = { capability: 'language', scope: { ...scope, idempotencyKey: 'operation' },
  messages: [{ role: 'user', content: 'Hello' }], maxOutputTokens: 20, search: 'native' };
const completed = { type: 'response.completed', response: { id: 'fixture', status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }],
  usage: { input_tokens: 8, input_tokens_details: { cached_tokens: 2 }, output_tokens: 3 },
  tool_usage: { web_search: { num_requests: 1 } } } };
const line = (value: unknown) => 'data: ' + JSON.stringify(value) + '\r\n\r\n';
function fixture(events: string) {
  const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>(async () => new Response(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(events);
      for (let i = 0; i < bytes.length; i += 17) controller.enqueue(bytes.slice(i, i + 17));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } }));
  const adapter = createFoundryLanguageCapability(route, { resource: 'fixture', apiKey: 'fixture', maxSearchRequests: 2 }, fetcher);
  const progress = jest.fn();
  const complete = jest.fn().mockResolvedValue(undefined);
  const reconcile = jest.fn().mockResolvedValue(undefined);
  const admit = jest.fn().mockResolvedValue({ complete, reconcile });
  const run = () => executeScopedCapability({ request, scope, routeId: route.id, billingMode: 'managed',
    signal: new AbortController().signal, progress, resolve: async () => adapter, admit });
  return { fetcher, progress, complete, reconcile, admit, run };
}
it('streams bounded provisional text and settles only the terminal native-search receipt', async () => {
  const f = fixture(line({ type: 'response.created', response: { id: 'fixture' } }) +
    line({ type: 'response.web_search_call.searching' }) + line({ type: 'response.output_text.delta', delta: 'Hello' }) + line(completed));
  await expect(f.run()).resolves.toMatchObject({ output: { text: 'Hello' }, receipt: { usage: { status: 'reported',
    units: expect.arrayContaining([{ meter: 'web-search-requests', quantity: '1' }]) } } });
  expect(f.admit.mock.invocationCallOrder[0]).toBeLessThan(f.fetcher.mock.invocationCallOrder[0]);
  expect(f.progress.mock.calls).toEqual([[{ type: 'search', status: 'searching' }], [{ type: 'text', text: 'Hello' }]]);
  expect(f.complete).toHaveBeenCalledTimes(1);
  expect(f.reconcile).not.toHaveBeenCalled();
  const body = JSON.parse(String(f.fetcher.mock.calls[0][1]?.body));
  expect(body).toMatchObject({ stream: true, store: false, max_tool_calls: 2 });
});
it('never treats interrupted text, failure or mismatched receipt as completed usage', async () => {
  for (const suffix of ['', line({ type: 'response.failed' }), line({ ...completed, response: { ...completed.response, id: 'foreign' } })]) {
    const f = fixture(line({ type: 'response.created', response: { id: 'fixture' } }) +
      line({ type: 'response.output_text.delta', delta: 'Partial' }) + suffix);
    await expect(f.run()).rejects.toThrow();
    expect(f.complete).not.toHaveBeenCalled();
    expect(f.reconcile).toHaveBeenCalledWith({ dispatched: true, receipt: undefined });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  }
});
