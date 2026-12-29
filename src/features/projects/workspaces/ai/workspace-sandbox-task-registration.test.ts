/** @jest-environment node */

import type { Database } from '@/shared/db';

import { createWorkspaceSandboxTaskWorkerRegistration } from './workspace-sandbox-task-registration';

describe('workspace sandbox shared-job registration', () => {
  const previous = process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED;

  afterEach(() => {
    if (previous === undefined) delete process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED;
    else process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED = previous;
  });

  it('stays disabled unless explicitly enabled', () => {
    delete process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED;
    expect(createWorkspaceSandboxTaskWorkerRegistration({} as Database)).toBeNull();
  });

  it('fails closed when enabled without an injected isolation boundary', () => {
    process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED = 'true';
    expect(() => createWorkspaceSandboxTaskWorkerRegistration({} as Database)).toThrow(
      'dependencies are unavailable',
    );
  });
});
