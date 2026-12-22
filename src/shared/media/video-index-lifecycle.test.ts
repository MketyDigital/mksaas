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
