import { isDeploymentLookupAuthorized } from './hostname-lookup-auth';

describe('deployment hostname lookup authorization', () => {
  it('accepts any exact non-empty secret value without a special format or minimum length', () => {
    expect(isDeploymentLookupAuthorized('s', 'Bearer s')).toBe(true);
    expect(isDeploymentLookupAuthorized('lookup:secret/$+_=', 'Bearer lookup:secret/$+_=')).toBe(true);
  });

  it('fails closed for missing, empty, line-broken, or mismatched secrets', () => {
    expect(isDeploymentLookupAuthorized(undefined, 'Bearer s')).toBe(false);
    expect(isDeploymentLookupAuthorized('', 'Bearer ')).toBe(false);
    expect(isDeploymentLookupAuthorized('s\r\nInjected: yes', 'Bearer s\r\nInjected: yes')).toBe(false);
    expect(isDeploymentLookupAuthorized('s', 'bearer s')).toBe(false);
    expect(isDeploymentLookupAuthorized('s', 'Bearer other')).toBe(false);
  });
});
