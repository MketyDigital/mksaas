/** @jest-environment node */
import { studioMediaPolicySchema } from './studio-media-policies';

test('requires explicit positive rates and bounded CPU allocation', () => {
  const policy = { kind: 'cpu-render', maxSeconds: 300, minorPerUnit: '0.25', providerUsdMicrosPerUnit: '12.5' };
  expect(studioMediaPolicySchema.parse(policy)).toEqual(policy);
  expect(studioMediaPolicySchema.safeParse({ ...policy, maxSeconds: 601 }).success).toBe(false);
  expect(studioMediaPolicySchema.safeParse({ ...policy, minorPerUnit: '0' }).success).toBe(false);
  expect(studioMediaPolicySchema.safeParse({ ...policy, providerUsdMicrosPerUnit: undefined }).success).toBe(false);
  expect(studioMediaPolicySchema.safeParse({ ...policy, provider: 'unapproved' }).success).toBe(false);
});

test('index policy requires explicit resource configuration', () => {
  const policy = { kind: 'video-index', maxSourceMs: 10000, minorPerUnit: '1', providerUsdMicrosPerUnit: '2' };
  expect(studioMediaPolicySchema.safeParse(policy).success).toBe(false);
  expect(studioMediaPolicySchema.safeParse({ ...policy, indexer: { enabled: false } }).success).toBe(false);
});
