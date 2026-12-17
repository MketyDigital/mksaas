import type { CapabilityProgress } from './capability-contracts';
import { mapFoundryLanguageResponse } from './capability-mappings';

/** Bounded SSE decoder. Only the completed response is billing evidence;
 * deltas are provisional, never a substitute for terminal provider counters.
 */
export async function readFoundryResponseStream(
  response: Response, nativeSearch: boolean, signal: AbortSignal, progress: (event: CapabilityProgress) => void,
) {
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Foundry stream response is unavailable.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let bytes = 0;
  let data: string[] = [];
  let dataSize = 0;
  let responseId: string | undefined;
  let textSize = 0;
  function consume(line: string): ReturnType<typeof mapFoundryLanguageResponse> | undefined {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line.startsWith('data:')) {
      const value = line.slice(5).replace(/^ /, '');
      dataSize += value.length;
      if (dataSize > 2_000_000 || data.length >= 4096) throw new Error('Foundry stream event exceeds limits.');
      data.push(value);
      return;
    }
    if (line !== '' || !data.length) return;
    const raw = data.join('\n');
    data = [];
    dataSize = 0;
    if (raw === '[DONE]') throw new Error('Foundry stream ended without a completed response.');
    const event = JSON.parse(raw) as { type?: unknown; delta?: unknown; response?: { id?: unknown } };
    if (!event || typeof event.type !== 'string') throw new Error('Invalid Foundry stream event.');
    if (event.type === 'response.created') {
      if (typeof event.response?.id !== 'string' || !event.response.id || (responseId && responseId !== event.response.id)) {
        throw new Error('Foundry stream identity mismatch.');
      }
      responseId = event.response.id;
    } else if (event.type === 'response.output_text.delta') {
      if (typeof event.delta !== 'string') throw new Error('Invalid Foundry stream text.');
      textSize += event.delta.length;
      if (textSize > 250_000) throw new Error('Foundry stream text exceeds limits.');
      if (event.delta) progress({ type: 'text', text: event.delta });
    } else if (nativeSearch && event.type === 'response.web_search_call.searching') {
      progress({ type: 'search', status: 'searching' });
    } else if (nativeSearch && event.type === 'response.web_search_call.completed') {
      progress({ type: 'search', status: 'completed' });
    } else if (event.type === 'response.completed') {
      const result = mapFoundryLanguageResponse(event.response, nativeSearch);
      if (responseId && result.providerRequestId !== responseId) throw new Error('Foundry stream identity mismatch.');
      return result;
    } else if (['error', 'response.failed', 'response.incomplete'].includes(event.type)) {
      throw new Error('Foundry stream did not complete.');
    }
    return undefined;
  }
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 4_000_000) throw new Error('Foundry stream exceeds limits.');
      pending += decoder.decode(chunk.value, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        const result = consume(line);
        if (result) return result;
      }
    }
    throw new Error('Foundry stream ended without a completed response.');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
