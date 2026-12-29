/** @jest-environment node */
jest.mock('ai', () => ({
  jsonSchema: jest.fn((schema) => schema),
  stepCountIs: jest.fn(),
  streamText: jest.fn(),
  tool: jest.fn((definition) => definition),
}));

import { type LanguageModel, streamText } from 'ai';

import { type CentralAiStreamEvent, streamCentralSdkStep } from './sdk-stream';

it('streams SDK text and a tool proposal with the step usage receipt', async () => {
  jest.mocked(streamText).mockReturnValue({
    fullStream: (async function* () {
      yield { type: 'text-delta', text: 'Draft ready' };
      yield { type: 'tool-call', toolCallId: 'call-a', toolName: 'draft', input: { name: 'Example' } };
      yield { type: 'finish-step', usage: { inputTokens: 9, outputTokens: 3 } };
      yield { type: 'finish', finishReason: 'tool-calls' };
    })(),
  } as never);

  const events: CentralAiStreamEvent[] = [];
  for await (const event of streamCentralSdkStep({} as LanguageModel, {
    model: 'fixture',
    system: 'Draft an app.',
    messages: [{ role: 'user', content: 'Help.' }],
    tools: [{ name: 'draft', inputSchema: { type: 'object' } }],
    signal: new AbortController().signal,
  }))
    events.push(event);

  expect(events).toEqual([
    { type: 'text', text: 'Draft ready' },
    { type: 'tool-call', id: 'call-a', name: 'draft', input: { name: 'Example' } },
    { type: 'finished', reason: 'tool-calls', inputTokens: 9, outputTokens: 3 },
  ]);
  expect(streamText).toHaveBeenCalledTimes(1);
  expect(streamText).toHaveBeenCalledWith(expect.objectContaining({ maxRetries: 0 }));
});
