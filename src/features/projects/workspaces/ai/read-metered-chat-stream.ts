type Citation = { url: string; title?: string };
/** Never treat a partial answer as a settled conversation message. */
export async function readMeteredChatStream(response: Response, onText: (text: string) => void, onSearch: (searching: boolean) => void, onProjectRead?: () => void) {
  if (!response.ok || !response.body) throw new Error('Metered response unavailable.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let bytes = 0;
  let result: { answer: string; citations: Citation[] } | undefined;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 4_000_000) throw new Error('Metered response exceeds limits.');
      pending += decoder.decode(chunk.value, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (!line.trim()) continue;
        if (result) throw new Error('Unexpected data after completed response.');
        const event = JSON.parse(line);
        if (event.type === 'error') throw new Error('Metered Workspace chat could not complete.');
        if (event.type === 'text' && typeof event.text === 'string') onText(event.text);
        else if (event.type === 'search' && ['searching', 'completed'].includes(event.status)) onSearch(event.status === 'searching');
        else if (event.type === 'project-read') onProjectRead?.();
        else if (event.type === 'finished' && typeof event.answer === 'string' && event.answer.trim() && Array.isArray(event.citations)) {
          const citations = event.citations.filter((item: Citation) => item && typeof item.url === 'string' && /^https?:\/\//i.test(item.url))
            .map(({ url, title }: Citation) => ({ url, ...(typeof title === 'string' ? { title } : {}) }));
          result = { answer: event.answer, citations };
        } else throw new Error('Invalid metered response.');
      }
    }
    if (!result || pending.trim()) throw new Error('Metered Workspace chat was interrupted.');
    return result;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
