/** @jest-environment node */
import { NextRequest } from 'next/server';

import { GET, POST } from './route';

const mockGetSession = jest.fn();
const mockRead = jest.fn();
const mockRespond = jest.fn();
const mockAccess = jest.fn();
jest.mock('@/features/product-contracts/server/studio-identity', () => ({
  studioOrigin: 'https://studio.mkety.com', studioCookie: '__Host-mkety_studio',
}));
jest.mock('@/features/product-contracts/server/payment', () => ({ startProductContractCheckout: jest.fn() }));
jest.mock('@/features/product-contracts/server/service', () => ({
  createProductContractService: () => ({ respond: mockRespond, access: mockAccess }),
}));
jest.mock('@/shared/lib/auth/repository', () => ({ getSessionByToken: (...args: unknown[]) => mockGetSession(...args) }));
jest.mock('@/shared/db/request', () => ({
  withRequestDatabase: (run: (database: unknown) => unknown) => run({
    select: () => ({ from: () => {
      const chain = { innerJoin: () => chain, where: () => chain, limit: () => mockRead() };
      return chain;
    } }),
  }),
}));

const origin = 'https://studio.mkety.com';
const engagementId = '24e3d60b-6e2a-4fe4-a761-e4dde34907e3';
const contractId = '68afe9d2-1006-49fb-8b89-092a52c69c35';
const hash = 'a'.repeat(64);
const previousFlag = process.env.MKETY_STUDIO_AUTH_ENABLED;
const contract = {
  version: 1, status: 'active', termsSha256: hash,
  terms: {
    legalVersion: 'v1', parties: 'Fixture parties', signatorySubject: 'signer', memberSubjects: ['seat'],
    startsAt: '2026-01-01T00:00:00Z', endsAt: '2050-01-01T00:00:00Z', currency: 'USD', commitmentMinor: '100',
    minimumFundingMinor: '100', serviceFeeMinor: '0', spendingLimitMinor: '100', fundingMode: 'full_period',
    engagementType: 'fixed_project', capabilities: ['render'], rateVersion: 'r1', rightsAndData: 'Fixture rights',
    serviceAndCancellation: 'Fixture service',
  },
};

function readAs(subject: string) {
  mockRead.mockResolvedValue([{ subject, contract, engagement: { id: engagementId, tenantId: 'tenant' } }]);
}
function request(body?: object) {
  return new NextRequest(`${origin}/api/studio/contracts?engagementId=${engagementId}&contractId=${contractId}`, {
    method: body ? 'POST' : 'GET', headers: { cookie: '__Host-mkety_studio=fixture', origin },
    body: body && JSON.stringify({ ...body, engagementId, contractId }),
  });
}
beforeEach(() => {
  jest.clearAllMocks();
  process.env.MKETY_STUDIO_AUTH_ENABLED = 'true';
  mockGetSession.mockResolvedValue({ user: { id: 'user' } });
  mockAccess.mockResolvedValue({ capabilities: ['render'] });
});
afterAll(() => {
  if (previousFlag === undefined) delete process.env.MKETY_STUDIO_AUTH_ENABLED;
  else process.env.MKETY_STUDIO_AUTH_ENABLED = previousFlag;
});

it('gives a named Studio member active entitlements without exposing terms or payment operations', async () => {
  readAs('seat');
  const response = await GET(request());
  expect(await response.json()).toEqual({ entitlement: { capabilities: ['render'] } });
  expect(mockGetSession).toHaveBeenCalledWith('fixture', expect.anything(), 'studio');
  expect((await POST(request({ operation: 'checkout', amountMinor: '100' }))).status).toBe(404);
  mockAccess.mockResolvedValueOnce(null);
  expect((await GET(request())).status).toBe(404);
});

it('rejects unrelated subjects and permits the named signatory to see and accept the quoted version', async () => {
  readAs('unrelated');
  expect((await GET(request())).status).toBe(404);
  expect((await POST(request({ operation: 'accept', hash }))).status).toBe(404);
  expect(mockRespond).not.toHaveBeenCalled();
  readAs('signer');
  expect(await (await GET(request())).json()).toMatchObject({ termsHash: hash, terms: { parties: 'Fixture parties' } });
  expect((await POST(request({ operation: 'accept', hash }))).status).toBe(200);
  expect(mockRespond).toHaveBeenCalledWith(expect.objectContaining({ productKey: 'studio' }), contractId, 'signer', hash, true);
});

it('never serializes internal policy or legacy cost fields to the signatory', async () => {
  const historical = { ...contract, internalCostPolicy: { limitUsdMicros: '987654', approvedBy: 'ops' },
    terms: { ...contract.terms, providerCostLimitUsdMicros: '123456' } };
  mockRead.mockResolvedValue([{ subject: 'signer', contract: historical, engagement: { id: engagementId, tenantId: 'tenant' } }]);
  const response = await GET(request());
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.termsHash).toBe(hash);
  expect(body.terms).toMatchObject({ commitmentMinor: '100', spendingLimitMinor: '100', rateVersion: 'r1' });
  expect(JSON.stringify(body)).not.toMatch(/providerCostLimitUsdMicros|internalCostPolicy|987654|123456|approvedBy/);
  mockRead.mockResolvedValue([{ subject: 'signer', contract: { ...historical, status: 'offered' }, engagement: { id: engagementId, tenantId: 'tenant' } }]);
  expect((await GET(request())).status).toBe(404);
  expect((await POST(request({ operation: 'accept', hash }))).status).toBe(404);
  expect(mockRespond).not.toHaveBeenCalled();
});
