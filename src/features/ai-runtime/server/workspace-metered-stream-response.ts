import type { CapabilityProgress, SourceCitation } from '../providers/capability-contracts';

type Result = { answer: string; citations: SourceCitation[] };
export type WorkspaceStreamProgress = CapabilityProgress | { type: 'project-read' };
/** Only customer-safe provisional events; the final answer is sent after
 * durable accounting settlement. Cancellation aborts the same provider call.
 */
export function workspaceMeteredStreamResponse(
  requestSignal: AbortSignal,
  run: (signal: AbortSignal, progress: (event: WorkspaceStreamProgress) => void) => Promise<Result>,
) {
  const stop = new AbortController();
  const signal = AbortSignal.any([requestSignal, stop.signal, AbortSignal.timeout(24_000)]);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: unknown) => {
        if (!stop.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
      };
      try {
        const result = await run(signal, (event) => {
          if (event.type === 'text') emit({ type: 'text', text: event.text });
          else if (event.type === 'search') emit({ type: 'search', status: event.status });
          else if (event.type === 'project-read') emit({ type: 'project-read' });
        });
        signal.throwIfAborted();
        emit({ type: 'finished', answer: result.answer, citations: result.citations.map(({ url, title }) => ({ url, title })) });
      } catch {
        emit({ type: 'error', message: 'Metered Workspace chat could not complete. Check access, available MKredit, or service availability.' });
      } finally {
        if (!stop.signal.aborted) controller.close();
      }
    },
    cancel() { stop.abort(); },
  });
  return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'private, no-store' } });
}
