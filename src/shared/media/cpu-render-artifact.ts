import { createHash } from 'node:crypto';
import { z } from 'zod';

import { executeCpuProcessing } from './cpu-executor';
import { cpuProcessingSchema } from './cpu-processing';

const id = z.uuid();
const outputScopeSchema = z.strictObject({
  product: z.literal('studio'),
  tenantId: id,
  projectId: id,
  contractId: id,
  operationKey: z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/),
});
type OutputScope = z.infer<typeof outputScopeSchema>;
type Source = ReturnType<typeof import('./cpu-processing').planCpuProcessing>['sources'][number];
type WorkerOptions = Omit<Parameters<typeof executeCpuProcessing>[1], 'signal' | 'authorize'>;
type Result = Awaited<ReturnType<typeof executeCpuProcessing>>;

type Dependencies = {
  worker: WorkerOptions;
  signal: AbortSignal;
  authorizeOutput(scope: OutputScope): Promise<void>;
  authorizeSource(source: Source, scope: OutputScope): Promise<void>;
  storeOutput(input: {
    scope: OutputScope & { idempotencyKey: string };
    output: { bytes: Uint8Array; mimeType: string };
    signal: AbortSignal;
  }): Promise<string>;
  execute?: typeof executeCpuProcessing;
};

/** Execute CPU render work and save its output as a private immutable artifact.
 * The trusted caller supplies the contract-bound scope. The customer receives
 * only an artifact reference marked for rights review, never bytes or a grant.
 */
export async function executeAndStoreCpuRender(rawRequest: unknown, rawScope: unknown, dependencies: Dependencies) {
  const request = cpuProcessingSchema.parse(rawRequest);
  const scope = outputScopeSchema.parse(rawScope);
  const signal = dependencies.signal;
  signal.throwIfAborted();

  await dependencies.authorizeOutput(scope);
  signal.throwIfAborted();

  const run = dependencies.execute ?? executeCpuProcessing;
  const result: Result = await run(request, {
    ...dependencies.worker,
    signal,
    authorize: (source) => dependencies.authorizeSource(source, scope),
  });
  signal.throwIfAborted();

  // Recheck contract and output authority after CPU work, before any durable write.
  await dependencies.authorizeOutput(scope);
  signal.throwIfAborted();

  const identity = JSON.stringify([scope.tenantId, scope.projectId, scope.contractId, scope.operationKey]);
  const operationDigest = createHash('sha256').update(identity).digest('hex');
  const artifactId = id.parse(await dependencies.storeOutput({
    scope: {
      product: 'studio',
      tenantId: scope.tenantId,
      projectId: scope.projectId,
      contractId: scope.contractId,
      operationKey: scope.operationKey,
      idempotencyKey: 'studio-output:' + scope.contractId + ':' + operationDigest,
    },
    output: { bytes: result.bytes, mimeType: result.contentType },
    signal,
  }));
  signal.throwIfAborted();

  return {
    artifactId,
    status: 'rights-review-required' as const,
    sha256: result.sha256,
    contentType: result.contentType,
    durationMs: result.durationMs,
    version: result.version,
    compute: result.compute,
  };
}
