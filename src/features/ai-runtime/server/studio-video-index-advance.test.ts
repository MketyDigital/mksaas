import { indexCacheKey } from '@/shared/media/video-index-lifecycle';
import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';
import { createVideoIndexStore } from '@/shared/media/video-index-store';
import { createStudioVideoIndexAdvancer } from './studio-video-index-advance';

jest.mock('@/shared/media/video-index-store', () => ({ createVideoIndexStore: jest.fn() }));

const scope: VideoIndexScope = {
  product: 'studio',
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  contractId: '33333333-3333-4333-8333-333333333333',
  artifactId: '44444444-4444-4444-8444-444444444444',
  revisionId: '55555555-5555-4555-8555-555555555555',
  rightsDecisionId: '66666666-6666-4666-8666-666666666666',
  sourceSha256: 'a'.repeat(64),
  sourceDurationMs: 4000,
  preset: 'standard-video',
  version: 'indexer-v1',
};
const createStore = jest.mocked(createVideoIndexStore);

describe('createStudioVideoIndexAdvancer', () => {
  beforeEach(() => jest.clearAllMocks());

  test('uses durable claim and commercial dispatch before recording provider state', async () => {
    const key = await indexCacheKey(scope);
    const store = {
      read: jest.fn().mockResolvedValue(null),
      claim: jest.fn().mockResolvedValue(true),
      transition: jest.fn().mockResolvedValue(undefined),
    };
    createStore.mockResolvedValue(store as never);
    const reserveAndSubmit = jest.fn().mockResolvedValue('provider-video_1');
    const authorize = jest.fn().mockResolvedValue(undefined);
    const signal = new AbortController().signal;
    const advance = createStudioVideoIndexAdvancer({
      database: {} as never,
      transport: { poll: jest.fn() },
      authorize,
      reserveAndSubmit,
    });

    await expect(advance(scope, signal)).resolves.toEqual({ state: 'pending' });
    expect(createStore).toHaveBeenCalledWith({}, scope);
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(reserveAndSubmit).toHaveBeenCalledWith(scope, key, signal);
    expect(store.transition).toHaveBeenCalledWith(key, { state: 'dispatching' }, {
      state: 'pending', providerId: 'provider-video_1',
    });
  });

  test('does not claim or reserve usage when dispatch readiness fails', async () => {
    const store = { read: jest.fn().mockResolvedValue(null), claim: jest.fn() };
    createStore.mockResolvedValue(store as never);
    const reserveAndSubmit = jest.fn();
    const requireDispatchReady = jest.fn().mockRejectedValue(new Error('Source proof unavailable.'));
    const advance = createStudioVideoIndexAdvancer({
      database: {} as never,
      transport: { poll: jest.fn() },
      authorize: jest.fn().mockResolvedValue(undefined),
      requireDispatchReady,
      reserveAndSubmit,
    });
    const signal = new AbortController().signal;
    await expect(advance(scope, signal)).rejects.toThrow('Source proof unavailable.');
    expect(requireDispatchReady).toHaveBeenCalledWith(scope, signal);
    expect(store.claim).not.toHaveBeenCalled();
    expect(reserveAndSubmit).not.toHaveBeenCalled();
  });

  test('does not submit when another request already owns the durable claim', async () => {
    const store = {
      read: jest.fn().mockResolvedValue(null),
      claim: jest.fn().mockResolvedValue(false),
      transition: jest.fn(),
    };
    createStore.mockResolvedValue(store as never);
    const reserveAndSubmit = jest.fn();
    const advance = createStudioVideoIndexAdvancer({
      database: {} as never,
      transport: { poll: jest.fn() },
      authorize: jest.fn().mockResolvedValue(undefined),
      reserveAndSubmit,
    });

    await expect(advance(scope, new AbortController().signal)).resolves.toEqual({ state: 'pending' });
    expect(reserveAndSubmit).not.toHaveBeenCalled();
    expect(store.transition).not.toHaveBeenCalled();
  });
});
