import type { CentralAiStreamEvent } from './sdk-stream';

/** Lazily reads the provider and closes it when the client stops reading. */
export function centralAiStreamResponse(events: AsyncGenerator<CentralAiStreamEvent>, stop: AbortController): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const item = await events.next();
        if (item.done) controller.close();
        else controller.enqueue(encoder.encode(JSON.stringify(item.value) + '\n'));
      } catch {
        if (stop.signal.aborted) return;
        controller.enqueue(encoder.encode('{"type":"error","message":"AI streaming failed."}\n'));
        controller.close();
      }
    },
    async cancel() {
      stop.abort();
      await events.return(undefined);
    },
  });
  return new Response(body, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'private, no-store' },
  });
}
