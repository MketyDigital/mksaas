import type { Sandbox, SandboxGroupClient } from '@azure/containerapps-sandbox';
import { createHash } from 'node:crypto';

import { readPrivateObject } from '../infrastructure/read-private-object';
import type { AzureSandboxControlEvidence } from './azure-sandbox-sdk-transport';
import { WORKSPACE_PRIVATE_PREVIEW_PORT } from './contracts';
import { matchesWorkspacePackageHostRules } from './workspace-package-egress';

const unavailable = () => new Error('Native sandbox control evidence unavailable.');
const noEntries = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0);
const validId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const digest = /^sha256:[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** Canonical hash of the independently reviewed ARM group response. No values
 * from the response are emitted. A changed group fails closed for execution. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    return '{' + Object.keys(row).sort().map(key => JSON.stringify(key) + ':' + canonical(row[key])).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
export function sandboxGroupConfigurationSha256(value: unknown) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

type Reader = {
  sandboxes: Pick<SandboxGroupClient['sandboxes'], 'get' | 'count'>;
  diskImages: Pick<SandboxGroupClient['diskImages'], 'get'>;
};

/** Actual native read-back, not a receipt constructed from request defaults.
 * The group digest must have been independently reviewed for no implicit guest
 * secrets, mounts, identity, ingress or network bypass. Live acceptance must
 * also prove the provider's AfterCreation deletion semantics and exact-ID 404.
 * No control-plane mutation, guest command, public port or provider retry. */
export function createAzureSandboxNativeControl(options: {
  reader: Reader;
  subscriptionId: string;
  resourceGroup: string;
  group: string;
  region: string;
  groupSha256: string;
  diskImage: string;
  imageDigest: string;
  getManagementToken(signal: AbortSignal): Promise<string>;
  fetcher?: typeof fetch;
  allowPackageRegistries?: boolean;
  now?: () => number;
}): AzureSandboxControlEvidence {
  const { reader, subscriptionId, resourceGroup, group, region, groupSha256, diskImage, imageDigest } = options;
  if (!uuid.test(subscriptionId) || !/^[A-Za-z0-9_-]{1,90}$/.test(resourceGroup) ||
      !/^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/.test(group) || !/^[a-z0-9]{2,32}$/.test(region) ||
      !/^[a-f0-9]{64}$/.test(groupSha256) || !validId.test(diskImage) || !digest.test(imageDigest)) throw unavailable();
  const groupId = '/subscriptions/' + subscriptionId + '/resourceGroups/' + resourceGroup + '/providers/Microsoft.App/sandboxGroups/' + group;
  const now = options.now ?? Date.now;

  async function inspectGroup(signal: AbortSignal, reviewed: boolean) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const token = await options.getManagementToken(deadline);
    if (!/^[!-~]{1,16384}$/.test(token)) throw unavailable();
    const response = await (options.fetcher ?? fetch)('https://management.azure.com' + groupId + '?api-version=2026-07-01', {
      method: 'GET', redirect: 'error', cache: 'no-store', signal: deadline,
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
    });
    if (!response.ok || !response.body) { await response.body?.cancel().catch(() => {}); throw unavailable(); }
    const bytes = await readPrivateObject(response.body, undefined, 65_536, deadline);
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as {
      id?: string; location?: string; properties?: unknown; identity?: unknown;
    };
    deadline.throwIfAborted();
    if (value.id?.toLowerCase() !== groupId.toLowerCase() || value.location !== region || !value.properties ||
        (reviewed && sandboxGroupConfigurationSha256({ id: value.id, location: value.location,
          identity: value.identity ?? null, properties: value.properties }) !== groupSha256)) throw unavailable();
  }

  async function inspectDisk(signal: AbortSignal) {
    const image = await reader.diskImages.get(diskImage, { abortSignal: signal });
    signal.throwIfAborted();
    if (image.id !== diskImage || !image.image?.base?.endsWith('@' + imageDigest) ||
        image.status?.state !== 'Succeeded') throw unavailable();
  }

  async function readModel(id: string, signal: AbortSignal): Promise<Sandbox> {
    if (!validId.test(id)) throw unavailable();
    const model = await reader.sandboxes.get(id, { abortSignal: signal });
    signal.throwIfAborted();
    if (model.id !== id || model.state !== 'Running') throw unavailable();
    return model;
  }

  function isolation(model: Sandbox) {
    const source = model.sourcesRef;
    const policy = model.egressPolicy;
    const suspend = model.lifecycle?.autoSuspend;
    const deletion = model.lifecycle?.autoDelete;
    const createdAt = Date.parse(model.createdAt ?? '');
    const duration = deletion?.deleteIntervalSeconds;
    const idle = suspend?.interval;
    const cpu = model.resources?.cpu;
    const memory = model.resources?.memory;
    // Exact requested integer millicores/MiB, or canonical equivalent 1/2 and Gi.
    const cpuMillicores = typeof cpu === 'string' && /^\d+m$/.test(cpu) ? Number(cpu.slice(0,-1))
      : typeof cpu === 'string' && /^[12]$/.test(cpu) ? Number(cpu) * 1000 : NaN;
    const memoryMiB = typeof memory === 'string' && /^\d+Mi$/.test(memory) ? Number(memory.slice(0,-2))
      : typeof memory === 'string' && /^[1-4]Gi$/.test(memory) ? Number(memory.slice(0,-2)) * 1024 : NaN;
    if (source?.diskImage?.id !== diskImage || source.diskImage.isPublic !== false || source.snapshot || source.pod || source.artifactVersion ||
        (model.region !== undefined && model.region !== region) ||
        !Number.isInteger(cpuMillicores) || cpuMillicores < 1 || cpuMillicores > 2000 ||
        !Number.isInteger(memoryMiB) || memoryMiB < 1 || memoryMiB > 4096 ||
        suspend?.enabled !== true || suspend.mode !== 'None' || typeof idle !== 'number' || !Number.isInteger(idle) || idle < 1 ||
        deletion?.enabled !== true || deletion.trigger !== 'AfterCreation' || deletion.deleteIntervalInDays !== undefined ||
        typeof duration !== 'number' || !Number.isInteger(duration) || duration < 60 || duration > 1800 || idle > duration ||
        !Number.isSafeInteger(createdAt) || createdAt > now() || createdAt + duration * 1000 <= now() ||
        policy?.enforcementMode !== 'Enforced' || policy.trafficInspection !== 'Full' ||
        policy.http?.defaultAction !== 'Deny' || policy.http.trafficInspection !== 'Full' || policy.http.defaultForward ||
        !matchesWorkspacePackageHostRules(policy.http.hostRules, options.allowPackageRegistries === true) || !noEntries(policy.http.rules) ||
        (policy.defaultAction !== undefined && policy.defaultAction !== 'Deny') ||
        !noEntries(policy.hostRules) || !noEntries(policy.rules) ||
        policy.transportRules?.defaultAction !== 'Deny' || !noEntries(policy.transportRules.rules) ||
        policy.tds || policy.postgres || model.agentIdentity || !noEntries(model.identitySettings) ||
        !noEntries(model.credentialRefs) || !noEntries(model.connections) || !noEntries(model.gatewayConnections) ||
        !noEntries(model.volumes) || !noEntries(model.contentPackageDownloads) || model.customerVnetConnectionName ||
        !noEntries(model.ports) || model.appUrl) throw unavailable();
    return { nativeId: model.id, cpuMillicores, memoryMiB, idleSeconds: idle,
      deadlineAt: createdAt + duration * 1000, approvedImage: true, denyAllEgress: options.allowPackageRegistries !== true,
      ...(options.allowPackageRegistries ? { packageRegistryEgress: true } : {}),
      noGuestIdentity: true, noGuestSecrets: true, noSharedMounts: true, noPublicIngress: true };
  }

  return {
    async assertCreatePolicy(input, requestedImage, signal) {
      if (requestedImage !== diskImage || !validId.test(input.jobId) ||
          input.deadlineAt <= now() || input.deadlineAt > now() + 1800_000) throw unavailable();
      await inspectGroup(signal, true);
      await inspectDisk(signal);
    },
    async inspectIsolation(id, model, signal) {
      if (model.id !== id || model.state !== 'Running') throw unavailable();
      await inspectGroup(signal, true);
      await inspectDisk(signal);
      return isolation(await readModel(id, signal));
    },
    async assertPrivatePort(id, port, signal) {
      if (port !== WORKSPACE_PRIVATE_PREVIEW_PORT) throw unavailable();
      // Recheck both group/disk drift and the exact recorded instance.
      // No public port creation or mutable image fallback.
      await inspectGroup(signal, true);
      await inspectDisk(signal);
      isolation(await readModel(id, signal));
    },
    async confirmPermanentDeletion(id, signal) {
      if (!validId.test(id)) throw unavailable();
      // Cleanup remains available after an execution-policy change. Prove
      // the exact group still exists and the separate reader can access it.
      await inspectGroup(signal, false);
      const count = await reader.sandboxes.count({ abortSignal: signal });
      if (!Number.isSafeInteger(count.count) || count.count < 0) throw unavailable();
      try {
        await reader.sandboxes.get(id, { abortSignal: signal });
        return false;
      } catch (error) {
        signal.throwIfAborted();
        return Boolean(error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 404);
      }
    },
  };
}
