/** @jest-environment node */
import { readMeteredChatStream } from './read-metered-chat-stream';

it('publishes only a completed answer and discards interrupted provisional text', async () => {
  const text = jest.fn();
  const search = jest.fn();
  const part = '{"type":"text","text":"Partial"}\n';
  await expect(readMeteredChatStream(new Response(part), text, search)).rejects.toThrow('interrupted');
  expect(text).toHaveBeenCalledWith('Partial');
  const final = '{"type":"finished","answer":"Final","citations":[{"url":"https://example.org"},{"url":"javascript:alert(1)"}]}\n';
  await expect(readMeteredChatStream(new Response(part + final), text, search)).resolves.toEqual({
    answer: 'Final', citations: [{ url: 'https://example.org' }],
  });
  await expect(readMeteredChatStream(new Response(final + part), text, search)).rejects.toThrow('Unexpected');
});

it('accepts only the customer-safe project-read progress event', async () => {
  const read = jest.fn();
  await expect(readMeteredChatStream(new Response('{"type":"project-read"}\n{"type":"finished","answer":"Final","citations":[]}\n'), jest.fn(), jest.fn(), read)).resolves.toEqual({ answer: 'Final', citations: [] });
  expect(read).toHaveBeenCalledTimes(1);
});
