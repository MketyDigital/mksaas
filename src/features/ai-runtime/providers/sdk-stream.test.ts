/** @jest-environment node */
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

import { type CentralAiStreamEvent, streamCentralSdkStep } from './sdk-stream';

const usage = {
  inputTokens: { total: 9, noCache: 9, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 3, text: 3, reasoning: 0 },
};

it('streams SDK text and a tool proposal with a completion receipt', async () => {
  const model = new MockLanguageModelV4({
    doStream: {
      stream: simulateReadableStream({
        chunks: [
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 'text-a' },
          { type: 'text-delta', id: 'text-a', delta: 'Draft ready' },
          { type: 'text-end', id: 'text-a' },
          { type: 'tool-call', toolCallId: 'call-a', toolName: 'draft', input: '{"name":"Example"}' },
          { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
        ],
      }),
    },
  });
  const events: CentralAiStreamEvent[] = [];
  for await (const event of streamCentralSdkStep(model, {
    model: 'fixture',
    system: 'Draft an app.',
    messages: [{ role: 'user', content: 'Help.' }],
    tools: [{ name: 'draft', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } }],
    signal: new AbortController().signal,
  }))
    events.push(event);

  expect(events).toEqual([
    { type: 'text', text: 'Draft ready' },
    { type: 'tool-call', id: 'call-a', name: 'draft', input: { name: 'Example' } },
    { type: 'finished', reason: 'tool-calls', inputTokens: 9, outputTokens: 3 },
  ]);
  expect(model.doStreamCalls).toHaveLength(1);
});
