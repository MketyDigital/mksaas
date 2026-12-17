import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { projects } from '@/shared/db/schema';

import { type ManagedStreamStepAdmission, streamAdmittedCentralStep } from '../providers/central-stream';
import type { CentralAiStreamEvent, CentralAiStreamRequest, CentralAiToolDefinition } from '../providers/sdk-stream';

type Scope = Parameters<typeof streamAdmittedCentralStep>[0]['scope'];
type Proposal = Extract<CentralAiStreamEvent, { type: 'tool-call' }>;
type ToolResult = { type: 'tool-result'; id: string; name: 'get_project_summary'; result: { name: string; slug: string; type: string } };
export type WorkspaceReadOnlyEvent = CentralAiStreamEvent | ToolResult;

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
export async function* streamWorkspaceReadOnlyStep(input: {
  database: Pick<Database, 'select'>;
  scope: Scope;
  request: Omit<CentralAiStreamRequest, 'tools' | 'nativeSearch'>;
  authorize(scope: Scope): Promise<void>;
  admit(scope: Scope, request: CentralAiStreamRequest): Promise<ManagedStreamStepAdmission>;
  dispatch(request: CentralAiStreamRequest): AsyncIterable<CentralAiStreamEvent>;
}): AsyncGenerator<WorkspaceReadOnlyEvent> {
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
