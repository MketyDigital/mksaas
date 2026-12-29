import type { createMediaDerivationReuse } from '@/shared/infrastructure/media-derivation-reuse';

import { reuseStudioMedia } from './studio-media-reuse';

const scope = { product: 'studio' as const, tenantId: 'tenant', projectId: 'project' };
const contract = { productKey: 'studio' as const, tenantId: scope.tenantId, engagementId: 'engagement' };
const profile = { operation: 'media-index-v1' as const, provider: 'indexer', modelVersion: '1', pipelineVersion: '1',
  parametersSha256: 'a'.repeat(64), reusePolicySha256: 'b'.repeat(64) };
const artifact = { revision: { ...scope, artifactId: 'result', revisionId: 'revision' }, storage: 'azure-blob' as const,
  sha256: 'c'.repeat(64), byteLength: 1, contentType: 'application/json' };
const plan = { admission: { scope, operation: profile.operation, idempotencyKey: 'fixture', requestSha256: 'd'.repeat(64) },
  inputs: { version: 1 as const, artifacts: [] } };

it('applies only the approved customer tariff after verified reuse', async () => {
  const lookup = jest.fn<ReturnType<ReturnType<typeof createMediaDerivationReuse>>, Parameters<ReturnType<typeof createMediaDerivationReuse>>>()
    .mockResolvedValue({ status: 'reused', artifact, jobId: 'job', plan });
  const ledger = { access: jest.fn().mockResolvedValue({ capabilities: ['analysis'], rateVersion: 'r1' }),
    chargeReusedService: jest.fn().mockResolvedValue({ charged: true }) };
  const authorize = jest.fn().mockResolvedValue(undefined);
  const input = { lookup, ledger, authorize, scope, contract, contractId: 'contract', sourceId: 'source', profile,
    capability: 'analysis', operationKey: 'customer-analysis', signal: new AbortController().signal };
  await reuseStudioMedia({ ...input, tariff: { kind: 'included', rateVersion: 'r1' } });
  expect(ledger.chargeReusedService).not.toHaveBeenCalled();
  const tariff = { kind: 'per-service' as const, amountMinor: 4n, rateVersion: 'r1' };
  const result = await reuseStudioMedia({ ...input, tariff });
  expect(result).toMatchObject({ status: 'reused', artifact });
  expect(ledger.chargeReusedService).toHaveBeenCalledWith(contract, 'contract', {
    requestKey: expect.stringMatching(/^reuse:/), resultFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    capability: 'analysis', amountMinor: 4n, rateVersion: 'r1',
  });
  expect(lookup.mock.invocationCallOrder[1]).toBeLessThan(ledger.chargeReusedService.mock.invocationCallOrder[0]);
  lookup.mockResolvedValueOnce({ status: 'missing', plan });
  await expect(reuseStudioMedia({ ...input, tariff })).resolves.toMatchObject({ status: 'missing' });
  expect(ledger.chargeReusedService).toHaveBeenCalledTimes(1);
  await expect(reuseStudioMedia({ ...input, tariff: { ...tariff, rateVersion: 'other' } })).rejects.toThrow('tariff');
  expect(lookup).toHaveBeenCalledTimes(3);
  authorize.mockRejectedValueOnce(new Error('Source rights unavailable'));
  await expect(reuseStudioMedia({ ...input, tariff })).rejects.toThrow('Source rights');
  expect(lookup).toHaveBeenCalledTimes(3);
  authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Result rights unavailable'));
  await expect(reuseStudioMedia({ ...input, tariff })).rejects.toThrow('Result rights');
  expect(ledger.chargeReusedService).toHaveBeenCalledTimes(1);
  expect(authorize).toHaveBeenLastCalledWith(expect.objectContaining({ artifactIds: ['source', 'result'] }));
});
