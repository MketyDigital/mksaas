import { z } from 'zod';

import { buildVideoExplanationMessages } from './indexed-video-evidence';
import { createVideoAnalysisFlow } from './video-analysis-flow';
import type { VideoAnalysisAdvance } from './video-analysis-flow';
import type { VideoIndexScope } from './video-index-lifecycle';

const id = z.uuid();
const commandSchema = z.strictObject({
  tenantId: id,
  projectId: id,
  contractId: id,
  artifactId: id,
  operationKey: z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/),
  question: z.string().trim().min(1).max(2000),
});
type Command = z.infer<typeof commandSchema>;
type SourceRequest = Pick<Command, 'tenantId' | 'projectId' | 'contractId' | 'artifactId'>;
type ExplanationMessages = ReturnType<typeof buildVideoExplanationMessages>;
type SourceResolution = VideoIndexScope | { state: 'pending' | 'failed' };

/** Server composition for the customer analysis operation. Resolve source scope
 * from the approved immutable revision, advance the on-demand index lifecycle,
 * then send bounded evidence to the separately metered language capability.
 * Provider selection remains entirely inside the injected server dependencies.
 */
export function createStudioVideoAnalysisService(dependencies: {
  resolveSource(input: SourceRequest, signal: AbortSignal): Promise<SourceResolution>;
  advance(scope: VideoIndexScope, signal: AbortSignal): Promise<VideoAnalysisAdvance>;
  explain(input: {
    scope: VideoIndexScope;
    messages: ExplanationMessages;
    operationKey: string;
  }, signal: AbortSignal): Promise<unknown>;
}) {
  return async (raw: unknown, signal: AbortSignal) => {
    const command = commandSchema.parse(raw);
    signal.throwIfAborted();
    const source = {
      tenantId: command.tenantId,
      projectId: command.projectId,
      contractId: command.contractId,
      artifactId: command.artifactId,
    };
    const resolved = await dependencies.resolveSource(source, signal);
    if ('state' in resolved) return { state: resolved.state };
    const scope = resolved;
    if (scope.tenantId !== source.tenantId || scope.projectId !== source.projectId ||
        scope.contractId !== source.contractId || scope.artifactId !== source.artifactId ||
        scope.product !== 'studio') {
      throw new Error('Resolved video source is outside the requested contract scope.');
    }
    signal.throwIfAborted();
    const flow = createVideoAnalysisFlow({
      advance: dependencies.advance,
      explain: (input, stop) => dependencies.explain({
        ...input,
        operationKey: command.operationKey,
      }, stop),
    });
    return flow(scope, command.question, signal);
  };
}
