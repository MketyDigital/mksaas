import type { CreateSandboxRequest } from '@azure/containerapps-sandbox';
import { setTimeout as delay } from 'node:timers/promises';

import { AZURE_WORKSPACE_SANDBOX_PROVIDER, AZURE_WORKSPACE_SANDBOX_VERSION,
  type AzureWorkspaceSandboxTransport } from './azure-workspace-sandbox';
import { type AzureSandboxPortTunnel, readAzureSandboxPrivateHttp } from './azure-sandbox-private-http';
import { type SandboxTask, type SandboxTaskResult, WORKSPACE_PRIVATE_PREVIEW_PORT } from './contracts';
import { assertWorkspaceSourceArchive } from './workspace-archive';
import { workspacePackageHostRules } from './workspace-package-egress';

/** Structural subset of the documented @azure/containerapps-sandbox 2.x API.
 * The actual SDK package and frozen lockfile must be verified before binding.
 * No untyped runtime import or automatic package install in a worker.
 */
type CallOptions = { abortSignal: AbortSignal };
// The actual SDK permits an absent state. Only an explicit Running state
// can advance to isolation verification; absent state stays in bounded polling.
type SandboxModel = { id: string; state?: string };
type ExecEvent =
  | { type: 'stdout' | 'stderr'; data: string | Uint8Array }
  | { type: 'exitCode'; exitCode: number }
  | { type: 'error' | 'closed' };
interface ExecSession {
  receive(): Promise<ExecEvent>;
  close(): Promise<void>;
}

export interface AzureSandboxSdkClient {
  sandboxes: {
    create(input: CreateSandboxRequest, options: CallOptions): Promise<SandboxModel>;
    get(id: string, options: CallOptions): Promise<SandboxModel>;
    writeFile(id: string, path: string, bytes: Uint8Array, options: CallOptions & { createDirs: false }): Promise<{ success: boolean }>;
    startExecSession(id: string, input: { command: string; arguments: string[];
      allocateTerminal: false; enableStandardInput: false }, options: CallOptions): Promise<ExecSession>;
    startPortForward(id: string, port: number, options: CallOptions): Promise<AzureSandboxPortTunnel>;
    delete(id: string, options: CallOptions): Promise<unknown>;
  };
}

type CreateInput = Parameters<AzureWorkspaceSandboxTransport['create']>[0];
type Isolation = Awaited<ReturnType<AzureWorkspaceSandboxTransport['inspectIsolation']>>;

/** Actual control-plane/group evidence, not environment-only assertions. A
 * reviewed external deadline mechanism must remain effective during crashes.
 * The published idle/suspend/auto-delete policy alone is not such evidence.
 */
export interface AzureSandboxControlEvidence {
  assertCreatePolicy(input: CreateInput, diskImage: string, signal: AbortSignal): Promise<void>;
  inspectIsolation(nativeId: string, sandbox: SandboxModel, signal: AbortSignal): Promise<Isolation>;
  confirmPermanentDeletion(nativeId: string, signal: AbortSignal): Promise<boolean>;
  assertPrivatePort(nativeId: string, port: number, signal: AbortSignal): Promise<void>;
}

const validId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const runner = '/opt/mkety-sandbox/runner.mjs';
const archivePath = '/workspace/source.zip';

function assertId(id: string) {
  if (!validId.test(id)) throw new Error('Invalid native sandbox identity.');
}

function untilAborted<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason ?? new Error('Sandbox SDK call cancelled.'));
    signal.addEventListener('abort', aborted, { once: true });
    Promise.resolve().then(() => { signal.throwIfAborted(); return work(); })
      .then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}

async function closeBounded(resource: { close(): Promise<void> }) {
  await untilAborted(AbortSignal.timeout(3_000), () => resource.close());
}

function outputCollector(maxBytes: number) {
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 65_536) throw new Error('Invalid sandbox log cap.');
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  return {
    append(data: string | Uint8Array) {
      // Bound the copied text even when a single SDK event is large.
      const remaining = maxBytes - size;
      const clipped = typeof data === 'string' ? data.slice(0, remaining) : data.subarray(0, remaining);
      const bytes = typeof clipped === 'string' ? Buffer.from(clipped, 'utf8') : Buffer.from(clipped);
      if (data.length > clipped.length || bytes.length > remaining) truncated = true;
      const retained = bytes.subarray(0, remaining);
      if (retained.length) { chunks.push(retained); size += retained.length; }
    },
    result() {
      const decoded = new TextDecoder().decode(Buffer.concat(chunks, size));
      // Invalid UTF-8 expands to replacement characters. Encode at most once
      // into a bounded buffer, retaining only complete Unicode code points.
      const buffer = new Uint8Array(maxBytes);
      const encoded = new TextEncoder().encodeInto(decoded, buffer);
      return { output: decoded.slice(0, encoded.read), outputTruncated: truncated || encoded.read < decoded.length };
    },
  };
}

/** Private preview needs only the exact native port-forward operation. */
export function createAzureSandboxPrivateIngress({ client, control }: {
  client: { sandboxes: Pick<AzureSandboxSdkClient['sandboxes'], 'startPortForward'> };
  control: Pick<AzureSandboxControlEvidence, 'assertPrivatePort'>;
}) {
  async function call<T>(signal: AbortSignal, work: () => Promise<T>) {
    const value = await untilAborted(signal, work);
    signal.throwIfAborted();
    return value;
  }
  async function read(target: { nativeId: string; port: number }, path: string, method: 'GET' | 'HEAD', signal: AbortSignal) {
    assertId(target.nativeId);
    if (target.port !== WORKSPACE_PRIVATE_PREVIEW_PORT) throw new Error('Private sandbox port unavailable.');
    await call(signal, () => control.assertPrivatePort(target.nativeId, target.port, signal));
    const pending = client.sandboxes.startPortForward(target.nativeId, target.port, { abortSignal: signal });
    void pending.then((tunnel) => {
      if (signal.aborted) void closeBounded(tunnel).catch(() => {});
    }, () => {});
    const tunnel = await call(signal, () => pending);
    try { return await readAzureSandboxPrivateHttp(tunnel, target.port, path, method, signal); }
    finally { await closeBounded(tunnel); }
  }

  return { provider: AZURE_WORKSPACE_SANDBOX_PROVIDER, version: AZURE_WORKSPACE_SANDBOX_VERSION, read };
}

/** SDK-facing transport. The supplied execution client must disable native
 * create retries; the separately scoped cleanup client must retain deletion
 * access while execution is disabled. Never bind production by default.
 */
export function createAzureSandboxSdkTransport(options: {
  client: AzureSandboxSdkClient;
  cleanupClient: { sandboxes: Pick<AzureSandboxSdkClient['sandboxes'], 'delete'> };
  control: AzureSandboxControlEvidence;
  diskImage: string;
  allowPackageRegistries?: boolean;
  now?: () => number;
}) {
  const { client, cleanupClient, control, diskImage } = options;
  if (!validId.test(diskImage)) throw new Error('A reviewed private sandbox image is required.');
  const now = options.now ?? Date.now;
  const receipts = new Map<string, Isolation>();
  const previewSessions = new Map<string, ExecSession>();

  async function call<T>(signal: AbortSignal, work: () => Promise<T>) {
    const value = await untilAborted(signal, work);
    signal.throwIfAborted();
    return value;
  }

  async function session(nativeId: string, args: string[], signal: AbortSignal) {
    assertId(nativeId);
    signal.throwIfAborted();
    const pending = client.sandboxes.startExecSession(nativeId, {
      command: '/usr/local/bin/node', arguments: [runner, ...args],
      allocateTerminal: false, enableStandardInput: false,
    }, { abortSignal: signal });
    // If the SDK returns a late session after abort, close it independently.
    void pending.then((opened) => {
      if (signal.aborted) void closeBounded(opened).catch(() => {});
    }, () => {});
    return call(signal, () => pending);
  }

  async function run(nativeId: string, args: string[], maxBytes: number, signal: AbortSignal): Promise<SandboxTaskResult> {
    const output = outputCollector(maxBytes);
    const opened = await session(nativeId, args, signal);
    try {
      for (;;) {
        const event = await call(signal, () => opened.receive());
        if (event.type === 'stdout' || event.type === 'stderr') output.append(event.data);
        else if (event.type === 'exitCode' && Number.isSafeInteger(event.exitCode)) {
          return { status: event.exitCode === 0 ? 'succeeded' : 'failed', ...output.result() };
        } else throw new Error('Sandbox command did not return a terminal exit code.');
      }
    } finally { await closeBounded(opened); }
  }

  const { read } = createAzureSandboxPrivateIngress({ client, control });

  const transport: AzureWorkspaceSandboxTransport = {
    async create(input, signal, beforeDispatch) {
      assertId(input.jobId);
      await call(signal, () => control.assertCreatePolicy(input, diskImage, signal));
      // Policy rejection above is definitive non-dispatch; do not mark native
      // creation ambiguous until the actual request boundary.
      // Reserve time for provider startup. Reject after read-back if Azure's
      // creation-relative deadline nevertheless exceeds the requested bound.
      const deleteIntervalSeconds = Math.floor((input.deadlineAt - now()) / 1000) - 30;
      if (!Number.isSafeInteger(deleteIntervalSeconds) || deleteIntervalSeconds < 60 || deleteIntervalSeconds > 1800 ||
          !Number.isSafeInteger(input.idleSeconds) || input.idleSeconds < 1 || input.idleSeconds > deleteIntervalSeconds) {
        throw new Error('Native sandbox lifecycle unavailable.');
      }
      await beforeDispatch();
      // The ID returned by native create is recorded by the outer allocation
      // fence before polling Running. Never repeat create to obtain the ID.
      signal.throwIfAborted();
      const sandbox = await client.sandboxes.create({
        sourcesRef: { diskImage: { id: diskImage, isPublic: false } },
        resources: { cpu: input.cpuMillicores + 'm', memory: input.memoryMiB + 'Mi' },
        labels: { 'mkety-job': input.jobId },
        lifecycle: { autoSuspend: { enabled: true, interval: input.idleSeconds, mode: 'None' },
          autoDelete: { enabled: true, trigger: 'AfterCreation', deleteIntervalSeconds } },
        egressPolicy: { http: { defaultAction: 'Deny', hostRules: workspacePackageHostRules(options.allowPackageRegistries === true), rules: [], trafficInspection: 'Full' },
          transportRules: { defaultAction: 'Deny', rules: [] }, enforcementMode: 'Enforced', trafficInspection: 'Full' },
        ports: [], connections: [], gatewayConnections: [], credentialRefs: [], volumes: [],
        contentPackageDownloads: [], identitySettings: [],
      }, { abortSignal: signal });
      assertId(sandbox.id);
      return { nativeId: sandbox.id };
    },

    async inspectIsolation(nativeId, signal) {
      assertId(nativeId);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      let model: SandboxModel;
      do {
        model = await call(deadline, () => client.sandboxes.get(nativeId, { abortSignal: deadline }));
        if (model.id !== nativeId) throw new Error('Native sandbox identity mismatch.');
        if (model.state === 'Running') break;
        if (model.state === 'Disabled') throw new Error('Native sandbox unavailable.');
        await delay(500, undefined, { signal: deadline });
      } while (true);
      const receipt = await call(deadline, () => control.inspectIsolation(nativeId, model, deadline));
      if (receipt.nativeId !== nativeId) throw new Error('Native isolation evidence mismatch.');
      receipts.set(nativeId, receipt);
      return receipt;
    },

    async restore(nativeId, archive, limits, signal) {
      assertId(nativeId);
      if (!receipts.has(nativeId)) throw new Error('Native sandbox has no isolation receipt.');
      assertWorkspaceSourceArchive(archive, limits);
      const uploaded = await call(signal, () => client.sandboxes.writeFile(nativeId, archivePath, archive,
        { createDirs: false, abortSignal: signal }));
      if (uploaded.success !== true) throw new Error('Native source transfer failed.');
      const restored = await run(nativeId, ['restore'], 4096, signal);
      if (restored.status !== 'succeeded') throw new Error('Native source restore failed.');
      if (options.allowPackageRegistries) {
        if (receipts.get(nativeId)?.packageRegistryEgress !== true) throw new Error('Registry isolation unavailable.');
        const installed = await run(nativeId, ['install-locked'], 4096, signal);
        if (installed.status !== 'succeeded') throw new Error('Locked dependencies unavailable.');
      }
    },

    async execute(nativeId, task: SandboxTask, maxOutputBytes, signal) {
      if (!receipts.has(nativeId) || !['run', 'build', 'test'].includes(task)) throw new Error('Native task unavailable.');
      return run(nativeId, [task], maxOutputBytes, signal);
    },

    async startPrivatePreview(nativeId, port, signal) {
      const receipt = receipts.get(nativeId);
      if (!receipt || port !== WORKSPACE_PRIVATE_PREVIEW_PORT || previewSessions.has(nativeId)) throw new Error('Native preview unavailable.');
      await call(signal, () => control.assertPrivatePort(nativeId, port, signal));
      // The guest runner itself stops after 120 seconds. Keep the published
      // lease inside that window, including startup and readiness polling.
      const previewDeadline = Math.min(receipt.deadlineAt, now() + 115_000);
      const opened = await session(nativeId, ['preview'], signal);
      previewSessions.set(nativeId, opened);
      // Drain output without exposing or retaining it. The private health read
      // below, not a guest log marker, is the readiness boundary.
      void (async () => {
        try {
          for (;;) {
            const event = await opened.receive();
            if (event.type !== 'stdout' && event.type !== 'stderr') break;
          }
        } catch { /* A later private read fails closed if the service exits. */ }
      })();
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
      while (!deadline.aborted && now() < previewDeadline) {
        try {
          const health = await read({ nativeId, port }, '/', 'GET', deadline);
          if (health.status === 200) {
            void health.body?.cancel().catch(() => {});
            if (now() >= previewDeadline) throw new Error('Native preview expired.');
            return { nativeId, port, expiresAt: previewDeadline, privateIngress: true };
          }
        } catch { deadline.throwIfAborted(); }
        await delay(500, undefined, { signal: deadline });
      }
      throw new Error('Native preview did not become ready.');
    },

    async deletePermanently(nativeId, signal) {
      assertId(nativeId);
      const running = previewSessions.get(nativeId);
      previewSessions.delete(nativeId);
      receipts.delete(nativeId);
      if (running) void closeBounded(running).catch(() => {});
      // An already deleted ID may produce a documented not-found error. Never
      // treat a generic exception as proof; the separate control read decides.
      try { await call(signal, () => cleanupClient.sandboxes.delete(nativeId, { abortSignal: signal })); }
      catch (error) {
        if (!error || typeof error !== 'object' || !('statusCode' in error) || error.statusCode !== 404) throw error;
      }
      if (!(await call(signal, () => control.confirmPermanentDeletion(nativeId, signal)))) {
        throw new Error('Native permanent deletion unconfirmed.');
      }
      return { nativeId, deleted: true };
    },
  };

  return { transport, ingress: { provider: AZURE_WORKSPACE_SANDBOX_PROVIDER,
    version: AZURE_WORKSPACE_SANDBOX_VERSION, read } };
}
