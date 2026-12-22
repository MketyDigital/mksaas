/** @jest-environment node */
import { advanceVideoIndex, indexCacheKey } from './video-index-lifecycle';

const id = '00000000-0000-4000-8000-000000000001';
const scope = { product: 'studio', tenantId: id, projectId: id, contractId: id, artifactId: id, revisionId: id, rightsDecisionId: id,
  sourceSha256: 'a'.repeat(64), sourceDurationMs: 1000, preset: 'standard-video', version: 'v1' };
it('never automatically resubmits an ambiguous dispatch', async () => {
  const deps = { authorize: jest.fn(async () => {}), read: jest.fn(async () => null), claim: jest.fn(async () => true),
    transition: jest.fn(async () => {}), submit: jest.fn(async () => { throw new Error('unknown'); }),
    poll: jest.fn(async () => ({ state: 'pending' as const })) };
  const signal = new AbortController().signal;
  expect(await advanceVideoIndex(scope, deps, signal)).toEqual({ state: 'reconcile' });
  expect(deps.transition).toHaveBeenCalledWith(await indexCacheKey(scope), { state: 'dispatching' }, { state: 'reconcile' });
  expect(deps.submit).toHaveBeenCalledTimes(1);
  expect(await indexCacheKey(scope)).not.toBe(await indexCacheKey({ ...scope, contractId: '00000000-0000-4000-8000-000000000002' }));
});

it('dispatches once, reauthorizes polling and reuses completed evidence on later requests', async () => {
  const evidence = { sourceSha256: scope.sourceSha256, sourceDurationMs: scope.sourceDurationMs, preset: scope.preset,
    version: scope.version, transcript: [], observations: [] };
  const deps = { authorize: jest.fn(async () => {}),
    read: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ state: 'pending' as const, providerId: 'provider_1' })
      .mockResolvedValueOnce({ state: 'completed' as const, providerId: 'provider_1', evidence }),
    claim: jest.fn(async () => true), transition: jest.fn(async () => {}),
    submit: jest.fn(async () => 'provider_1'),
    poll: jest.fn(async () => ({ state: 'completed' as const, evidence })) };
  const signal = new AbortController().signal;

  expect(await advanceVideoIndex(scope, deps, signal)).toEqual({ state: 'pending' });
  expect(await advanceVideoIndex(scope, deps, signal)).toEqual({ state: 'completed', evidence });
  expect(await advanceVideoIndex(scope, deps, signal)).toEqual({ state: 'completed', evidence });
  expect(deps.claim).toHaveBeenCalledTimes(1);
  expect(deps.submit).toHaveBeenCalledTimes(1);
  expect(deps.poll).toHaveBeenCalledTimes(1);
  expect(deps.authorize.mock.calls.length).toBeGreaterThanOrEqual(5);
  expect(deps.transition).toHaveBeenNthCalledWith(1, await indexCacheKey(scope), { state: 'dispatching' },
    { state: 'pending', providerId: 'provider_1' });
  expect(deps.transition).toHaveBeenNthCalledWith(2, await indexCacheKey(scope),
    { state: 'pending', providerId: 'provider_1' }, { state: 'completed', providerId: 'provider_1', evidence });
});

it('checks authorization before claiming or dispatching an index job', async () => {
  const deps = { authorize: jest.fn(async () => { throw new Error('rights revoked'); }),
    read: jest.fn(async () => null), claim: jest.fn(async () => true), transition: jest.fn(async () => {}),
    submit: jest.fn(async () => 'provider_1'), poll: jest.fn(async () => ({ state: 'pending' as const })) };
  await expect(advanceVideoIndex(scope, deps, new AbortController().signal)).rejects.toThrow('rights revoked');
  expect(deps.read).not.toHaveBeenCalled();
  expect(deps.claim).not.toHaveBeenCalled();
  expect(deps.submit).not.toHaveBeenCalled();
});

it('does not persist polled evidence after source rights are revoked', async () => {
  const evidence = { sourceSha256: scope.sourceSha256, sourceDurationMs: scope.sourceDurationMs, preset: scope.preset,
    version: scope.version, transcript: [], observations: [] };
  const deps = { authorize: jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('rights revoked')),
    read: jest.fn(async () => ({ state: 'pending' as const, providerId: 'provider_1' })),
    claim: jest.fn(async () => false), transition: jest.fn(async () => {}), submit: jest.fn(async () => 'provider_1'),
    poll: jest.fn(async () => ({ state: 'completed' as const, evidence })) };
  await expect(advanceVideoIndex(scope, deps, new AbortController().signal)).rejects.toThrow('rights revoked');
  expect(deps.poll).toHaveBeenCalledTimes(1);
  expect(deps.transition).not.toHaveBeenCalled();
});

it('rejects completed evidence bound to a different source digest', async () => {
  const evidence = { sourceSha256: 'b'.repeat(64), sourceDurationMs: scope.sourceDurationMs, preset: scope.preset,
    version: scope.version, transcript: [], observations: [] };
  const deps = { authorize: jest.fn(async () => {}),
    read: jest.fn(async () => ({ state: 'pending' as const, providerId: 'provider_1' })),
    claim: jest.fn(async () => false), transition: jest.fn(async () => {}), submit: jest.fn(async () => 'provider_1'),
    poll: jest.fn(async () => ({ state: 'completed' as const, evidence })) };
  await expect(advanceVideoIndex(scope, deps, new AbortController().signal)).rejects.toThrow('digest mismatch');
  expect(deps.transition).not.toHaveBeenCalled();
});
