import type { SourceCitation } from '../providers/capability-contracts';
import type { WorkspaceStreamProgress } from './workspace-metered-stream-response';
import type { WorkspaceReadOnlyEvent } from './workspace-read-only-tools';

/** Project only customer-safe events. A settled first step is not a complete
 * answer when tools are requested. Discard its preamble when continuation starts.
 */
export async function projectWorkspaceToolAnswer(
  events: AsyncIterable<WorkspaceReadOnlyEvent>, signal: AbortSignal, progress: (event: WorkspaceStreamProgress) => void,
) {
  let answer = '';
  let finished = false;
  const citations = new Map<string, SourceCitation>();
  for await (const event of events) {
    signal.throwIfAborted();
    if (finished) throw new Error('Unexpected event after Workspace completion.');
    if (event.type === 'text') {
      answer += event.text;
      if (answer.length > 250_000) throw new Error('Workspace answer exceeds limits.');
      progress({ type: 'text', text: event.text });
    } else if (event.type === 'tool-result') {
      answer = '';
      citations.clear();
      progress({ type: 'project-read' });
    } else if (event.type === 'source') {
      try {
        const url = new URL(event.url);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && citations.size < 100) {
          citations.set(event.url, { url: event.url, title: event.title });
        }
      } catch { /* Ignore invalid provider citations. */ }
    } else if (event.type === 'finished') {
      if (event.reason !== 'stop' && event.reason !== 'length') throw new Error('Workspace tool answer incomplete.');
      finished = true;
    } else {
      throw new Error('Unexpected Workspace tool proposal.');
    }
  }
  signal.throwIfAborted();
  if (!finished || !answer.trim()) throw new Error('Workspace tool answer incomplete.');
  return { answer, citations: [...citations.values()] };
}
