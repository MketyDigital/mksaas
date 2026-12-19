/** @jest-environment node */
import { NextRequest } from 'next/server';

import type { Database } from '@/shared/db';

import { createStudioWorkAuthorizer } from './studio-work-authorization';

const mockSession = jest.fn();
jest.mock('@/shared/lib/auth/repository', () => ({ getSessionByToken: (...args: unknown[]) => mockSession(...args) }));
jest.mock('./studio-identity', () => ({
  studioOrigin: 'https://studio.mkety.com', studioCookie: '__Host-mkety_studio',
}));

const origin = 'https://studio.mkety.com';
const projectId = '11111111-1111-4111-8111-111111111111';
const scope = { product: 'studio' as const, tenantId: 'tenant', projectId };
const contract = { productKey: 'studio' as const, engagementId: 'engagement', tenantId: scope.tenantId };
const work = { contract, contractId: 'contract', scope, capability: 'transcription', rateVersion: 'r1', artifactIds: ['source'] };
const terms = {
  legalVersion: 'v1', parties: 'Fixture parties', signatorySubject: 'signer', memberSubjects: ['seat'],
  studioProjectIds: [projectId], startsAt: '2026-01-01T00:00:00Z', endsAt: '2050-01-01T00:00:00Z',
  currency: 'USD', commitmentMinor: '100', minimumFundingMinor: '100', serviceFeeMinor: '0', spendingLimitMinor: '100',
  fundingMode: 'full_period', engagementType: 'fixed_project', capabilities: ['transcription'], rateVersion: 'r1',
  rightsAndData: 'Fixture rights', serviceAndCancellation: 'Fixture service',
};
const row = { subject: 'seat', contract: { terms, termsSha256: 'a'.repeat(64), status: 'active', startsAt: new Date(terms.startsAt),
  endsAt: new Date(terms.endsAt), acceptedAt: new Date(), provisionedAt: new Date() } };
const previous = process.env.MKETY_STUDIO_AUTH_ENABLED;

function fixture() {
  const read = jest.fn().mockResolvedValue([row]);
  const chain = { innerJoin: () => chain, where: () => chain, limit: read };
  const database = { select: () => ({ from: () => chain }) } as unknown as Database;
  const request = new NextRequest(origin + '/api/studio/work', { method: 'POST',
    headers: { origin, cookie: '__Host-mkety_studio=fixture' } });
  const authorizeArtifact = jest.fn().mockResolvedValue(true);
  const authorize = createStudioWorkAuthorizer({ database, request, authorizeArtifact });
  return { read, database, request, authorize, authorizeArtifact };
}

beforeEach(() => {
  process.env.MKETY_STUDIO_AUTH_ENABLED = 'true';
  mockSession.mockReset().mockResolvedValue({ user: { id: 'user' } });
});
afterAll(() => {
  if (previous === undefined) delete process.env.MKETY_STUDIO_AUTH_ENABLED;
  else process.env.MKETY_STUDIO_AUTH_ENABLED = previous;
});

it('authorizes only a Studio session, named seat, project and accepted rate with trusted artifact rights', async () => {
  const f = fixture();
  await expect(f.authorize(work)).resolves.toBeUndefined();
  expect(mockSession).toHaveBeenCalledWith('fixture', f.database, 'studio');
  expect(f.authorizeArtifact).toHaveBeenCalledWith(scope, 'source', 'user', 'contract', 'transcription', 'a'.repeat(64));
  f.authorizeArtifact.mockResolvedValueOnce(false);
  await expect(f.authorize(work)).rejects.toThrow('authorization unavailable');
  await expect(createStudioWorkAuthorizer(f)(work)).resolves.toBeUndefined();
  await expect(createStudioWorkAuthorizer({ database: f.database, request: f.request })(work))
    .rejects.toThrow('authorization unavailable');
});

it('denies legacy unbound terms, foreign or ambiguous seats, wrong project, inactive contracts and stale rates', async () => {
  const f = fixture();
  for (const rows of [
    [],
    [row, row],
    [{ ...row, subject: 'unrelated' }],
    [{ ...row, contract: { ...row.contract, status: 'suspended' } }],
    [{ ...row, contract: { ...row.contract, terms: { ...terms, studioProjectIds: undefined } } }],
  ]) {
    f.read.mockResolvedValueOnce(rows);
    await expect(f.authorize(work)).rejects.toThrow('authorization unavailable');
  }
  await expect(f.authorize({ ...work, scope: { ...scope, projectId: '22222222-2222-4222-8222-222222222222' } }))
    .rejects.toThrow('authorization unavailable');
  await expect(f.authorize({ ...work, rateVersion: 'old' })).rejects.toThrow('authorization unavailable');
  await expect(f.authorize({ ...work, scope: { ...scope, tenantId: 'other' } })).rejects.toThrow('authorization unavailable');
  mockSession.mockResolvedValueOnce(null);
  await expect(f.authorize(work)).rejects.toThrow('authorization unavailable');
  expect(f.authorizeArtifact).not.toHaveBeenCalled();
});
