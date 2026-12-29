/** @jest-environment node */

import { recoverSharedJobAccounting } from '@/features/ai-runtime/server/shared-job-admission';
import { recoverWorkspaceCapabilityAccounting } from '@/features/ai-runtime/server/workspace-capability-recovery';
import { recoverStudioCapabilityAccounting } from '@/features/product-contracts/server/studio-capability-recovery';
import { env } from '@/shared/runtime/worker-bindings';

import { POST } from './route';

jest.mock('@/features/ai-runtime/server/shared-job-admission', () => ({
  recoverSharedJobAccounting: jest.fn(),
}));
jest.mock('@/shared/runtime/worker-bindings', () => ({ env: {} }));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (run: (database: unknown) => unknown) => run({}) }));
jest.mock('@/features/product-contracts/server/studio-capability-recovery', () => ({ recoverStudioCapabilityAccounting: jest.fn() }));
jest.mock('@/features/ai-runtime/server/workspace-capability-recovery', () => ({
  recoverWorkspaceCapabilityAccounting: jest.fn(),
}));

const key = 'MKETY_SHARED_JOB_RECOVERY_SECRET';
const originalSecret = process.env[key];
const recover = jest.mocked(recoverSharedJobAccounting);

function request(authorization: string) {
  return new Request('https://app.example.com/api/internal/shared-jobs/recover', {
    method: 'POST',
    headers: { authorization },
    body: JSON.stringify({ batchSize: 100, tenantId: 'external' }),
  });
}

afterEach(() => {
  recover.mockReset();
  delete env[key];
  if (originalSecret === undefined) delete process.env[key];
  else process.env[key] = originalSecret;
});

it('fails closed without a configured secret or with a wrong bearer token', async () => {
  delete process.env[key];
  expect((await POST(request('Bearer fixture'))).status).toBe(401);
  process.env[key] = 'fixture';
  expect((await POST(request('Bearer invalid'))).status).toBe(401);
  expect(recover).not.toHaveBeenCalled();
  expect(recoverWorkspaceCapabilityAccounting).not.toHaveBeenCalled();
  expect(recoverStudioCapabilityAccounting).not.toHaveBeenCalled();
});

it('runs a bounded pass with the Worker binding and returns only counts', async () => {
  process.env[key] = 'unused-node-secret';
  env[key] = 'fixture';
  recover.mockResolvedValue({ expiredJobs: 2, accountingRequests: 1, finalizedJobs: 1 });
  jest.mocked(recoverWorkspaceCapabilityAccounting).mockResolvedValue({ workspaceSettled: 1, workspaceHeld: 0, workspaceReleased: 0, workspaceFlagged: 0 });
  jest.mocked(recoverStudioCapabilityAccounting).mockResolvedValue({ studioSettled: 1, studioHeld: 0 });
  const response = await POST(request('Bearer fixture'));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({
    ok: true, expiredJobs: 2, accountingRequests: 1, finalizedJobs: 1, workspaceSettled: 1, workspaceHeld: 0, workspaceReleased: 0, workspaceFlagged: 0, studioSettled: 1, studioHeld: 0,
  });
  expect(recover).toHaveBeenCalledTimes(1);
  expect(recover).toHaveBeenCalledWith(expect.anything(), 20);
  expect(recoverWorkspaceCapabilityAccounting).toHaveBeenCalledWith(20);
  expect(recoverStudioCapabilityAccounting).toHaveBeenCalledWith(expect.anything(), 20);
});

it('returns a retryable status without database details', async () => {
  process.env[key] = 'fixture';
  recover.mockRejectedValue(new Error('Database connection unavailable'));
  const response = await POST(request('Bearer fixture'));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ ok: false });
  expect(response.headers.get('cache-control')).toBe('no-store');
});
