import { studioDeploymentAllowsRequest } from './studio-deployment-boundary';

it('allows only the canonical Studio surface and health on an independent deployment', () => {
  for (const path of ['/', '/studio', '/api/studio/auth/callback', '/api/studio/media']) {
    expect(studioDeploymentAllowsRequest(new URL('https://studio.mkety.com' + path), 'studio')).toBe(true);
  }
  for (const path of ['/app', '/api/auth/session', '/api/internal/shared-jobs/recover', '/mail', '/api/v1/models']) {
    expect(studioDeploymentAllowsRequest(new URL('https://studio.mkety.com' + path), 'studio')).toBe(false);
  }
  expect(studioDeploymentAllowsRequest(new URL('https://app.mkety.com/api/studio/media'), 'studio')).toBe(false);
  expect(studioDeploymentAllowsRequest(new URL('https://origin.example.invalid/api/health'), 'studio')).toBe(true);
  expect(studioDeploymentAllowsRequest(new URL('https://app.mkety.com/app'), undefined)).toBe(true);
});
