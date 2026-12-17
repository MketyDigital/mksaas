/** @jest-environment node */
import type { NextRequest } from 'next/server';

import { createProductContractService } from '@/features/product-contracts/server/service';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import type { Database } from '@/shared/db';

import { createStudioCapabilityRuntime } from './studio-capability-runtime';
import { executeScopedCapability } from '../providers/capability-runtime';

jest.mock('@/features/product-contracts/server/service', () => ({ createProductContractService: jest.fn() }));
jest.mock('@/features/product-contracts/server/studio-work-authorization', () => ({ createStudioWorkAuthorizer: jest.fn() }));
jest.mock('../providers/capability-runtime', () => ({ executeScopedCapability: jest.fn() }));

it('authorizes the agreement and request scope before selecting a server-owned route', async () => {
  const access = jest.fn().mockResolvedValue({ capabilities: ['web-search'], rateVersion: 'r1' });
  jest.mocked(createProductContractService).mockReturnValue({ access } as unknown as ReturnType<typeof createProductContractService>);
  const authorize = jest.fn().mockResolvedValue(undefined);
  jest.mocked(createStudioWorkAuthorizer).mockReturnValue(authorize);
  const selectRoute = jest.fn().mockResolvedValue({ adapter: { route: { id: 'server-route' } }, price: { rateVersion: 'r1' } });
  const run = createStudioCapabilityRuntime({ database: {} as Database, request: {} as NextRequest, selectRoute });
  const scope = { product: 'studio' as const, tenantId: 'tenant', projectId: 'project' };
  const command = { contractId: 'contract', engagementId: 'engagement', scope,
    request: { capability: 'web-search', scope: { ...scope, idempotencyKey: 'step' }, query: 'Fixture', limit: 1 },
    signal: new AbortController().signal };
  await expect(run({ ...command, scope: { ...scope, projectId: 'foreign' } })).rejects.toThrow('scope');
  authorize.mockRejectedValueOnce(new Error('Seat unavailable'));
  await expect(run(command)).rejects.toThrow('Seat unavailable');
  expect(selectRoute).not.toHaveBeenCalled();
  selectRoute.mockResolvedValueOnce({ adapter: { route: { id: 'server-route' } }, price: { rateVersion: 'old' } });
  await expect(run(command)).rejects.toThrow('approved route');
  expect(executeScopedCapability).not.toHaveBeenCalled();
  await run(command);
  expect(selectRoute).toHaveBeenCalledWith('web-search', scope, command.request, 'r1');
  expect(executeScopedCapability).toHaveBeenCalledWith(expect.objectContaining({ routeId: 'server-route', billingMode: 'managed' }));
});
