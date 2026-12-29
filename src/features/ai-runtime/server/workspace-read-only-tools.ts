import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { projects } from '@/shared/db/schema';

import { type ManagedStreamStepAdmission, streamAdmittedCentralStep } from '../providers/central-stream';
import type { CentralAiStreamEvent, CentralAiStreamRequest, CentralAiToolDefinition } from '../providers/sdk-stream';

type Scope = Parameters<typeof streamAdmittedCentralStep>[0]['scope'];
type Proposal = Extract<CentralAiStreamEvent, { type: 'tool-call' }>;
export type WorkspaceReadOnlyToolResult = { type: 'tool-result'; id: string; name: 'get_project_summary'; result: { name: string; slug: string; type: string } };
export type WorkspaceReadOnlyEvent = CentralAiStreamEvent | WorkspaceReadOnlyToolResult;

const projectSummaryDefinition: CentralAiToolDefinition = {
  name: 'get_project_summary',
  description: 'Read the current authorized project name, slug and type.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};
const emptyInput = z.strictObject({});

/** One admitted model step plus a bounded, typed, read-only tool batch.
 * The trusted caller supplies commercial admission, dispatch, and a fresh
 * actor/project authorization check; no tool declarations from the client,
 * no arbitrary database queries, mutations, or automatic paid next step.
 */
type ReadOnlyStepInput = {
  database: Pick<Database, 'select'>;
  scope: Scope;
  request: Omit<CentralAiStreamRequest, 'tools' | 'nativeSearch'>;
  authorize(scope: Scope): Promise<void>;
  admit(scope: Scope, request: CentralAiStreamRequest): Promise<ManagedStreamStepAdmission>;
  dispatch(request: CentralAiStreamRequest): AsyncIterable<CentralAiStreamEvent>;
};

export async function* streamWorkspaceReadOnlyStep(input: ReadOnlyStepInput): AsyncGenerator<WorkspaceReadOnlyEvent> {
  const { scope, request } = input;
  request.signal.throwIfAborted();
  await input.authorize(scope);
  request.signal.throwIfAborted();
  const proposals: Proposal[] = [];
  let finished: Extract<CentralAiStreamEvent, { type: 'finished' }> | undefined;
  for await (const event of streamAdmittedCentralStep({
    scope, request: { ...request, tools: [projectSummaryDefinition], nativeSearch: false },
    admit: input.admit, dispatch: input.dispatch,
  })) {
    request.signal.throwIfAborted();
    if (event.type === 'tool-call') {
      proposals.push(event);
    } else if (event.type === 'finished') {
      finished = event;
    } else {
      yield event;
    }
  }
  if (!finished) throw new Error('Workspace step receipt unavailable.');
  // Validate the complete batch before any tool execution.
  const seen = new Set<string>();
  if (proposals.length > 8 || proposals.some((proposal) => {
    if (proposal.name !== projectSummaryDefinition.name || !/^[a-zA-Z0-9_-]{1,200}$/.test(proposal.id) ||
      seen.has(proposal.id) || !emptyInput.safeParse(proposal.input).success) return true;
    seen.add(proposal.id);
    return false;
  })) throw new Error('Workspace tool proposal unavailable.');
  for (const proposal of proposals) {
    request.signal.throwIfAborted();
    await input.authorize(scope);
    request.signal.throwIfAborted();
    const [project] = await input.database.select({ name: projects.name, slug: projects.slug, type: projects.type })
      .from(projects).where(and(eq(projects.id, scope.projectId), eq(projects.tenantId, scope.tenantId))).limit(1);
    if (!project) throw new Error('Workspace project unavailable.');
    request.signal.throwIfAborted();
    yield { type: 'tool-result', id: proposal.id, name: 'get_project_summary', result: project };
  }
  request.signal.throwIfAborted();
  yield finished;
}

/** Trusted two-step SDK orchestration. Each step has its own durable admission
 * identity. No client-supplied tool messages/results or third paid step.
 * The concrete dispatcher/admission must support the pinned route's complete
 * metering contract before this can be connected to a customer endpoint.
 */
export async function* streamWorkspaceReadOnlyConversation(input: ReadOnlyStepInput): AsyncGenerator<WorkspaceReadOnlyEvent> {
  const { scope, request } = input;
  if (scope.step !== 1 || request.messages.some((message) =>
    !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string')) {
    throw new Error('Workspace conversation must start with plain user and assistant messages.');
  }
  const results: WorkspaceReadOnlyToolResult[] = [];
  let firstFinished: Extract<CentralAiStreamEvent, { type: 'finished' }> | undefined;
  let firstText = '';
  for await (const event of streamWorkspaceReadOnlyStep(input)) {
    if (event.type === 'finished') firstFinished = event;
    else if (event.type === 'tool-result') {
      results.push(event);
      yield event;
    } else {
      if (event.type === 'text') {
        firstText += event.text;
        if (firstText.length > 100_000) throw new Error('Workspace tool continuation exceeds limits.');
      }
      yield event;
    }
  }
  if (!firstFinished) throw new Error('Workspace conversation receipt unavailable.');
  if (!results.length) {
    if (firstFinished.reason === 'tool-calls') throw new Error('Workspace tool results unavailable.');
    yield firstFinished;
    return;
  }
  if (firstFinished.reason !== 'tool-calls') throw new Error('Workspace tool continuation is unavailable.');
  const nextScope = { ...scope, step: 2 };
  request.signal.throwIfAborted();
  await input.authorize(nextScope);
  request.signal.throwIfAborted();
  // The only possible tool is the server-owned empty-input project summary.
  // Reconstruct its typed SDK call/result pair from verified local results.
  const messages: CentralAiStreamRequest['messages'] = [...request.messages, {
    role: 'assistant',
    content: [
      ...(firstText ? [{ type: 'text' as const, text: firstText }] : []),
      ...results.map(({ id, name }) => ({ type: 'tool-call' as const, toolCallId: id, toolName: name, input: {} })),
    ],
  }, {
    role: 'tool',
    content: results.map(({ id, name, result }) => ({
      type: 'tool-result' as const, toolCallId: id, toolName: name,
      output: { type: 'json' as const, value: result },
    })),
  }];
  for await (const event of streamAdmittedCentralStep({
    scope: nextScope, request: { ...request, messages, tools: [], nativeSearch: false },
    admit: input.admit, dispatch: input.dispatch,
  })) {
    if (event.type === 'tool-call' || (event.type === 'finished' && event.reason === 'tool-calls')) {
      throw new Error('Workspace continuation cannot execute additional tools.');
    }
    yield event;
  }
}
