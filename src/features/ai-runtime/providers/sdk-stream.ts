import { jsonSchema, type LanguageModel, type ModelMessage, stepCountIs, streamText, tool, type ToolSet } from 'ai';

export type CentralAiToolDefinition = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
};

export type CentralAiStreamRequest = {
  model: string;
  system: string;
  messages: ModelMessage[];
  signal: AbortSignal;
  maxOutputTokens?: number;
  tools?: CentralAiToolDefinition[];
  nativeSearch?: boolean;
};

export type CentralAiStreamEvent =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; id: string; name: string; input: unknown }
  | { type: 'source'; id: string; url: string; title?: string }
  | { type: 'finished'; inputTokens?: number; outputTokens?: number; reason: string };

const SEARCH_TOOL = 'web_search';

/** Runs one model step. Application tool calls are proposals for an authorized caller. */
export async function* streamCentralSdkStep(
  model: LanguageModel,
  request: CentralAiStreamRequest,
  nativeSearch?: ToolSet[string],
  internal?: { statelessAzure: true; onStepEvidence(evidence: unknown): void },
): AsyncGenerator<CentralAiStreamEvent> {
  request.signal.throwIfAborted();
  const tools: ToolSet = Object.create(null);
  if (request.nativeSearch && !nativeSearch) throw new Error('Native search is unavailable for this route.');
  if ((request.tools?.length ?? 0) > 16) throw new Error('Too many AI tools.');
  for (const definition of request.tools ?? []) {
    if (
      !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(definition.name) ||
      definition.name === SEARCH_TOOL ||
      Object.hasOwn(tools, definition.name)
    ) {
      throw new Error('Invalid or duplicate AI tool name.');
    }
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema(definition.inputSchema),
    });
  }
  if (request.nativeSearch && nativeSearch) tools[SEARCH_TOOL] = nativeSearch;
  const maxOutputTokens = request.maxOutputTokens ?? 900;
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 8192) {
    throw new Error('Invalid AI output token limit.');
  }

  const abort = new AbortController();
  const signal = AbortSignal.any([request.signal, abort.signal]);
  try {
    const result = streamText({
      model,
      system: request.system,
      messages: request.messages,
      maxOutputTokens,
      tools,
      stopWhen: stepCountIs(1),
      maxRetries: 0,
      ...(internal?.statelessAzure ? { providerOptions: { azure: { store: false } } } : {}),
      abortSignal: signal,
      timeout: 60_000,
      onError: () => {},
    });

    let usage: { inputTokens?: number; outputTokens?: number } | undefined;
    let evidence: unknown;
    for await (const event of result.fullStream) {
      signal.throwIfAborted();
      switch (event.type) {
        case 'text-delta':
          yield { type: 'text', text: event.text };
          break;
        case 'tool-call':
          if (!event.providerExecuted && Object.hasOwn(tools, event.toolName) && event.toolName !== SEARCH_TOOL) {
            yield { type: 'tool-call', id: event.toolCallId, name: event.toolName, input: event.input };
          }
          break;
        case 'source':
          if (event.sourceType === 'url') {
            yield { type: 'source', id: event.id, url: event.url, title: event.title };
          }
          break;
        case 'error':
        case 'tool-error':
          throw new Error('AI provider stream failed.');
        case 'abort':
          throw new Error('AI provider stream was aborted.');
        case 'finish-step':
          if (internal && usage) throw new Error('Unexpected multiple provider steps.');
          usage = { inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens };
          if (internal) evidence = event;
          break;
        case 'finish':
          if (event.finishReason === 'error' || event.finishReason === 'interrupted' || !usage) {
            throw new Error('AI provider stream failed or ended without a step receipt.');
          }
          internal?.onStepEvidence(evidence);
          yield {
            type: 'finished',
            ...usage,
            reason: event.finishReason,
          };
          return;
      }
    }
    throw new Error('AI provider stream ended without a completion receipt.');
  } finally {
    abort.abort();
  }
}
