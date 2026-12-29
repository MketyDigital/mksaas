/** @jest-environment node */
import type { WorkspaceReadOnlyEvent } from './workspace-read-only-tools';
import { projectWorkspaceToolAnswer } from './workspace-tool-answer';

const signal = new AbortController().signal;
const collect = async function* (events: WorkspaceReadOnlyEvent[]) { yield* events; };
const events: WorkspaceReadOnlyEvent[] = [
  { type: 'text', text: 'I will check.' },
  { type: 'tool-result', id: 'private-call', name: 'get_project_summary', result: { name: 'Private name', slug: 'private-slug', type: 'app' } },
  { type: 'text', text: 'The project is an app.' },
  { type: 'source', id: 'internal', url: 'javascript:alert(1)' },
  { type: 'finished', reason: 'stop', inputTokens: 123, outputTokens: 456 },
];
it('projects only the final settled answer and safe tool progress', async () => {
  const progress = jest.fn();
  await expect(projectWorkspaceToolAnswer(collect(events), signal, progress)).resolves.toEqual({ answer: 'The project is an app.', citations: [] });
  expect(progress.mock.calls).toEqual([[{ type: 'text', text: 'I will check.' }], [{ type: 'project-read' }], [{ type: 'text', text: 'The project is an app.' }]]);
  await expect(projectWorkspaceToolAnswer(collect(events.slice(0, -1)), signal, progress)).rejects.toThrow('incomplete');
  await expect(projectWorkspaceToolAnswer(collect([...events, { type: 'text', text: 'extra' }]), signal, progress)).rejects.toThrow('Unexpected');
});
