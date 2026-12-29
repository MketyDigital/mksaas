/** @jest-environment node */

import { DEFAULT_SANDBOX_LIMITS } from '@/shared/sandbox/contracts';

import { prepareWorkspaceSandboxTaskPlan } from './workspace-sandbox-task-plan-store';

const source = {
  revision: {
    product: 'ai-workspace' as const,
    tenantId: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222',
    artifactId: '33333333-3333-4333-8333-333333333333',
    revisionId: '44444444-4444-4444-8444-444444444444',
  },
  storage: 'azure-blob' as const,
  sha256: 'a'.repeat(64),
  byteLength: 2048,
  contentType: 'application/zip',
};
const operationKey = '77777777-7777-4777-8777-777777777777';
const scope = {
  product: 'ai-workspace' as const,
  tenantId: source.revision.tenantId,
  projectId: source.revision.projectId,
  userId: 'user-123',
};

describe('durable AI Workspace sandbox task plans', () => {
  it('binds task and user into a stable idempotency key and pins the source manifest', async () => {
    const build = await prepareWorkspaceSandboxTaskPlan({ operationKey, scope, source, task: 'build', limits: DEFAULT_SANDBOX_LIMITS });
    const repeated = await prepareWorkspaceSandboxTaskPlan({ operationKey, scope, source, task: 'build', limits: DEFAULT_SANDBOX_LIMITS });
    const test = await prepareWorkspaceSandboxTaskPlan({ operationKey, scope, source, task: 'test', limits: DEFAULT_SANDBOX_LIMITS });
    expect(build.planSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(build.planSha256).toBe(repeated.planSha256);
    expect(build.admission.idempotencyKey).toBe(repeated.admission.idempotencyKey);
    expect(build.admission.idempotencyKey).toBe(test.admission.idempotencyKey);
    expect(build.planSha256).not.toBe(test.planSha256);
    const newOperation = await prepareWorkspaceSandboxTaskPlan({
      operationKey: '88888888-8888-4888-8888-888888888888',
      scope, source, task: 'build', limits: DEFAULT_SANDBOX_LIMITS,
    });
    expect(build.admission.idempotencyKey).not.toBe(newOperation.admission.idempotencyKey);
    expect(build.inputs.artifacts).toEqual([{
      role: 'source', artifactId: source.revision.artifactId,
      revisionId: source.revision.revisionId, sha256: source.sha256,
    }]);
  });

  it('rejects a project scope that does not own the immutable source revision', async () => {
    await expect(prepareWorkspaceSandboxTaskPlan({
      operationKey,
      scope: { ...scope, projectId: '55555555-5555-4555-8555-555555555555' },
      source, task: 'run', limits: DEFAULT_SANDBOX_LIMITS,
    })).rejects.toThrow('scope mismatch');
  });

  it('rejects out of bounds source and resource values before admission', async () => {
    await expect(prepareWorkspaceSandboxTaskPlan({
      operationKey,
      scope, source: { ...source, byteLength: DEFAULT_SANDBOX_LIMITS.maxSourceBytes + 1 },
      task: 'run', limits: DEFAULT_SANDBOX_LIMITS,
    })).rejects.toThrow();
    await expect(prepareWorkspaceSandboxTaskPlan({
      operationKey, scope, source: { ...source, contentType: 'text/plain' }, task: 'run', limits: DEFAULT_SANDBOX_LIMITS,
    })).rejects.toThrow();
    await expect(prepareWorkspaceSandboxTaskPlan({
      operationKey, scope, source, task: 'run', limits: { ...DEFAULT_SANDBOX_LIMITS, maxSourceBytes: 1024 },
    })).rejects.toThrow();
    await expect(prepareWorkspaceSandboxTaskPlan({
      operationKey,
      scope, source, task: 'run', limits: { ...DEFAULT_SANDBOX_LIMITS, memoryMiB: 8192 },
    })).rejects.toThrow();
  });
});
