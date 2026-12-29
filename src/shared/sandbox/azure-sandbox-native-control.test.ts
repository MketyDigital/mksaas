/** @jest-environment node */
import type { Sandbox } from '@azure/containerapps-sandbox';

import { createAzureSandboxNativeControl, sandboxGroupConfigurationSha256 } from './azure-sandbox-native-control';

const subscriptionId = '11111111-1111-4111-8111-111111111111';
const groupId = '/subscriptions/' + subscriptionId + '/resourceGroups/fixture/providers/Microsoft.App/sandboxGroups/group';
const imageDigest = 'sha256:' + 'a'.repeat(64);
const signal = new AbortController().signal;
const now = Date.parse('2026-12-27T00:00:05Z');
function fixture() {
  const group = { id: groupId, location: 'westus3', identity: null, properties: { environmentId: 'fixture' } };
  const model: Sandbox = {
    id: 'native-a', state: 'Running', createdAt: '2026-12-27T00:00:00Z',
    sourcesRef: { diskImage: { id: 'disk-a', isPublic: false } },
    resources: { cpu: '1', memory: '2Gi' },
    lifecycle: { autoSuspend: { enabled: true, mode: 'None', interval: 120 },
      autoDelete: { enabled: true, trigger: 'AfterCreation', deleteIntervalSeconds: 570 } },
    egressPolicy: { trafficInspection: 'Full', enforcementMode: 'Enforced',
      http: { defaultAction: 'Deny', trafficInspection: 'Full', rules: [] },
      transportRules: { defaultAction: 'Deny', rules: [] } },
    ports: [],
  };
  const reader = { sandboxes: { get: jest.fn().mockResolvedValue(model), count: jest.fn().mockResolvedValue({count: 0}) },
    diskImages: { get: jest.fn().mockResolvedValue({ id: 'disk-a', image: { base: 'registry.example/runner@' + imageDigest },
      status: { state: 'Succeeded' } }) } };
  const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>().mockImplementation(async () => Response.json(group));
  const control = createAzureSandboxNativeControl({ reader, subscriptionId, resourceGroup: 'fixture', group: 'group',
    region: 'westus3', diskImage: 'disk-a', imageDigest, groupSha256: sandboxGroupConfigurationSha256(group),
    getManagementToken: async () => 'fixture-token', fetcher, now: () => now });
  return { control, reader, model, fetcher, group };
}

it('requires exact group and disk read-back, and derives deadline and resource limits from the actual model', async () => {
  const { control, model, reader, fetcher } = fixture();
  await control.assertCreatePolicy({ jobId: 'job-a', cpuMillicores: 1000, memoryMiB: 2048, idleSeconds: 120,
    deadlineAt: now + 600_000 }, 'disk-a', signal);
  expect(await control.inspectIsolation(model.id, model, signal)).toMatchObject({
    cpuMillicores: 1000, memoryMiB: 2048, idleSeconds: 120, deadlineAt: Date.parse(model.createdAt!) + 570_000,
    denyAllEgress: true, noGuestIdentity: true, noPublicIngress: true,
  });
  expect(fetcher.mock.calls[0][0]).toBe('https://management.azure.com' + groupId + '?api-version=2026-07-01');
  expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'GET', redirect: 'error' });
  reader.diskImages.get.mockResolvedValueOnce({ id: 'disk-a', image: { base: 'mutable:latest' }, status: { state: 'Succeeded' } });
  await expect(control.inspectIsolation(model.id, model, signal)).rejects.toThrow('evidence');
});

it('rejects drift, unbounded lifecycle, public ingress, missing egress controls and guest credentials', async () => {
  const { control, model, reader, fetcher, group } = fixture();
  for (const changed of [
    { ...model, lifecycle: { autoSuspend: model.lifecycle?.autoSuspend, autoDelete: { enabled: true, trigger: 'AfterSuspend', deleteIntervalSeconds: 570 } } },
    { ...model, egressPolicy: { ...model.egressPolicy, enforcementMode: 'Audit' } },
    { ...model, egressPolicy: { ...model.egressPolicy, transportRules: undefined } },
    { ...model, credentialRefs: ['secret'] },
    { ...model, ports: [{ port: 3000, url: 'https://public.example' }] },
    { ...model, createdAt: '2025-01-01T00:00:00Z' },
  ]) {
    reader.sandboxes.get.mockResolvedValueOnce(changed);
    await expect(control.inspectIsolation(model.id, model, signal)).rejects.toThrow('evidence');
  }
  fetcher.mockResolvedValueOnce(Response.json({ ...group, properties: { environmentId: 'different' } }));
  await expect(control.inspectIsolation(model.id, model, signal)).rejects.toThrow('evidence');
});

it('requires exact-ID deletion read-back in an accessible group, never a generic error', async () => {
  const { control, reader } = fixture();
  await expect(control.confirmPermanentDeletion('native-a', signal)).resolves.toBe(false);
  reader.sandboxes.get.mockRejectedValueOnce({ statusCode: 403 });
  await expect(control.confirmPermanentDeletion('native-a', signal)).resolves.toBe(false);
  reader.sandboxes.get.mockRejectedValueOnce({ statusCode: 404 });
  await expect(control.confirmPermanentDeletion('native-a', signal)).resolves.toBe(true);
  reader.sandboxes.count.mockRejectedValueOnce(new Error('group inaccessible'));
  await expect(control.confirmPermanentDeletion('native-a', signal)).rejects.toThrow();
});
