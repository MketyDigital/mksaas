/** @jest-environment node */
const mockAfter = jest.fn();

jest.mock('next/server', () => ({
  after: (work: () => Promise<void>) => mockAfter(work),
}));

import { env, waitUntil } from './worker-bindings';

describe('Native Node worker-binding boundary', () => {
  it('does not invent Worker bindings or credentials', () => {
    expect(env).toEqual({});
    expect(Object.isFrozen(env)).toBe(true);
    expect(env.AI).toBeUndefined();
    expect(env.MKETY_DB).toBeUndefined();
  });

  it('delegates request lifetime to Next after without pretending work completed', async () => {
    const promise = Promise.resolve('completed');
    waitUntil(promise);
    expect(mockAfter).toHaveBeenCalledTimes(1);
    const work = mockAfter.mock.calls[0][0] as () => Promise<void>;
    await expect(work()).resolves.toBeUndefined();
  });
});
