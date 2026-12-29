import {
  assertSandboxActive, assertSandboxHandle, assertSandboxRequest,
  type CpuSandboxAdapter, MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES,
  type SandboxHandle, type SandboxLimits, type SandboxRequest,
  type SandboxTask, type SandboxTaskResult, WORKSPACE_PRIVATE_PREVIEW_PORT,
} from './contracts';
import { assertWorkspaceSourceArchive } from './workspace-archive';
import type { WorkspaceSandboxRecoveryProvider } from './workspace-recovery';
import { verifyArtifactBytes } from '../infrastructure/private-artifacts';

export const AZURE_WORKSPACE_SANDBOX_PROVIDER = 'azure-container-apps-sandbox';
export const AZURE_WORKSPACE_SANDBOX_VERSION = 'mkety-cpu-v1';

type NativeAllocation = { state: 'revoked' } | { state: 'revoking'; nativeId: string };

export interface AzureWorkspaceAllocationStore {
  beginCreate(request: SandboxRequest): Promise<void>;
  recordCreated(request: SandboxRequest, id: string): Promise<void>;
  assertActive(request: SandboxRequest, id: string): Promise<void>;
  beginRevoke(request: SandboxRequest): Promise<NativeAllocation>;
  confirmDeleted(request: SandboxRequest, id: string): Promise<void>;
}

/** A trusted data-plane binding, not a public endpoint. The implementation must
 * disable native create retries, pin a reviewed image, enforce a hard provider
 * deadline, and keep all worker credentials out of the guest. No user code or
 * environment variables are supplied at creation. An isolation receipt must
 * reflect actual provider/group configuration rather than requested settings.
 */
export interface AzureWorkspaceSandboxTransport {
  /** Complete read-only policy checks first, then await beforeDispatch once
   * immediately before the single native create request. Never create without it. */
  create(input: {
    jobId: string; cpuMillicores: number; memoryMiB: number;
    idleSeconds: number; deadlineAt: number;
  }, signal: AbortSignal, beforeDispatch: () => Promise<void>): Promise<{ nativeId: string }>;
  inspectIsolation(nativeId: string, signal: AbortSignal): Promise<{
    nativeId: string; cpuMillicores: number; memoryMiB: number;
    idleSeconds: number; deadlineAt: number; approvedImage: boolean;
    denyAllEgress: boolean; packageRegistryEgress?: boolean; noGuestIdentity: boolean; noGuestSecrets: boolean;
    noSharedMounts: boolean; noPublicIngress: boolean;
  }>;
  /** Replace the workspace completely in a trusted preinstalled runner. No
   * source shell interpolation, install hooks, external downloads or host paths.
   */
  restore(nativeId: string, archive: Uint8Array<ArrayBuffer>, limits: SandboxLimits, signal: AbortSignal): Promise<void>;
  /** Fixed run/build/test task enumeration; bound output at the transport. */
  execute(nativeId: string, task: SandboxTask, maxOutputBytes: number, signal: AbortSignal): Promise<SandboxTaskResult>;
  /** Fixed runner + private ingress; no anonymous/public port publication. */
  startPrivatePreview?(nativeId: string, port: number, signal: AbortSignal): Promise<{
    nativeId: string; port: number; expiresAt: number; privateIngress: true;
  }>;
  /** Authoritative deletion of this exact native instance, including ports.
   * Not a suspend, asynchronous delete acceptance, or label lookup miss.
   */
  deletePermanently(nativeId: string, signal: AbortSignal): Promise<{ nativeId: string; deleted: true }>;
}

type Session = {
  request: SandboxRequest; nativeId: string;
  phase: 'created' | 'restoring' | 'ready' | 'executing' | 'executed'; revoked: boolean;
};

/** Native allocation lifecycle, intentionally not composed into a deployed worker
 * until the concrete SDK transport and its isolation/deletion evidence pass.
 * One-shot execution has no port publication; preview is a separate lifecycle.
 */
export function createAzureWorkspaceSandboxAdapter(options: {
  allocation: AzureWorkspaceAllocationStore;
  transport: AzureWorkspaceSandboxTransport;
  now?: () => number;
  allowPackageRegistries?: boolean;
}): CpuSandboxAdapter & WorkspaceSandboxRecoveryProvider {
  const { allocation, transport } = options;
  const now = options.now ?? Date.now;
  const identity = { provider: AZURE_WORKSPACE_SANDBOX_PROVIDER, version: AZURE_WORKSPACE_SANDBOX_VERSION };
  const sessions = new WeakMap<SandboxHandle, Session>();

  function owned(handle: SandboxHandle): Session {
    const session = sessions.get(handle);
    if (!session) throw new Error('Azure sandbox handle unavailable.');
    assertSandboxHandle(session.request, identity, handle);
    return session;
  }

  async function active(handle: SandboxHandle, signal: AbortSignal): Promise<Session> {
    signal.throwIfAborted();
    const session = owned(handle);
    if (session.revoked) throw new Error('Azure sandbox revoked.');
    assertSandboxActive(handle, now());
    await allocation.assertActive(session.request, session.nativeId);
    signal.throwIfAborted();
    assertSandboxActive(handle, now());
    return session;
  }

  async function revoke(request: SandboxRequest, signal: AbortSignal) {
    assertSandboxRequest(request);
    signal.throwIfAborted();
    const target = await allocation.beginRevoke(request);
    signal.throwIfAborted();
    if (target.state === 'revoked') return;
    const receipt = await transport.deletePermanently(target.nativeId, signal);
    if (receipt.nativeId !== target.nativeId || receipt.deleted !== true) {
      throw new Error('Azure sandbox deletion was not confirmed.');
    }
    // Persist definitive evidence even if the caller has just timed out.
    await allocation.confirmDeleted(request, target.nativeId);
    signal.throwIfAborted();
  }

  return {
    ...identity,
    async create(request, signal) {
      assertSandboxRequest(request);
      if (request.source.contentType !== 'application/zip' ||
          request.source.byteLength > MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES) throw new Error('Azure sandbox source unavailable.');
      signal.throwIfAborted();
      // Snapshot the trusted input; no later mutation of caller objects.
      const pinned = structuredClone(request);
      const at = now();
      if (!Number.isSafeInteger(at) || at < 0) throw new Error('Azure sandbox clock invalid.');
      const deadlineAt = at + pinned.limits.sessionSeconds * 1000;
      let fenced = false;
      const created = await transport.create({
        jobId: pinned.sandboxId, cpuMillicores: pinned.limits.cpuMillicores,
        memoryMiB: pinned.limits.memoryMiB, idleSeconds: pinned.limits.idleSeconds, deadlineAt,
      }, signal, async () => {
        if (fenced) throw new Error('Azure sandbox create fence repeated.');
        signal.throwIfAborted();
        await allocation.beginCreate(pinned);
        fenced = true;
      });
      if (!fenced) throw new Error('Azure sandbox create fence was not committed.');
      // Never retry a native create after an ambiguous response. Record the ID
      // before checking cancellation so durable recovery can delete late creates.
      await allocation.recordCreated(pinned, created.nativeId);
      signal.throwIfAborted();
      const isolation = await transport.inspectIsolation(created.nativeId, signal);
      signal.throwIfAborted();
      if (isolation.nativeId !== created.nativeId || isolation.approvedImage !== true ||
          (options.allowPackageRegistries ? isolation.packageRegistryEgress !== true || isolation.denyAllEgress !== false : isolation.denyAllEgress !== true) || isolation.noGuestIdentity !== true ||
          isolation.noGuestSecrets !== true || isolation.noSharedMounts !== true ||
          isolation.noPublicIngress !== true ||
          isolation.cpuMillicores !== pinned.limits.cpuMillicores ||
          isolation.memoryMiB !== pinned.limits.memoryMiB ||
          !Number.isSafeInteger(isolation.idleSeconds) || isolation.idleSeconds < 1 ||
          isolation.idleSeconds > pinned.limits.idleSeconds ||
          !Number.isSafeInteger(isolation.deadlineAt) || isolation.deadlineAt > deadlineAt) {
        throw new Error('Azure sandbox isolation not confirmed.');
      }
      const handle: SandboxHandle = Object.freeze({
        sandboxId: pinned.sandboxId, scope: Object.freeze({ ...pinned.scope }), provider: identity.provider,
        providerVersion: identity.version, expiresAt: isolation.deadlineAt,
      });
      assertSandboxActive(handle, now());
      await allocation.assertActive(pinned, created.nativeId);
      signal.throwIfAborted();
      assertSandboxActive(handle, now());
      sessions.set(handle, { request: pinned, nativeId: created.nativeId, phase: 'created', revoked: false });
      return handle;
    },

    async restore(handle, archive, limits, signal) {
      const session = await active(handle, signal);
      if (JSON.stringify(limits) !== JSON.stringify(session.request.limits) || session.phase !== 'created') {
        throw new Error('Azure sandbox restore unavailable.');
      }
      const bytes = new Uint8Array(archive);
      assertWorkspaceSourceArchive(bytes, session.request.limits);
      await verifyArtifactBytes(session.request.source, bytes.buffer);
      await active(handle, signal);
      if (session.phase !== 'created') throw new Error('Azure sandbox restore unavailable.');
      session.phase = 'restoring';
      await transport.restore(session.nativeId, bytes, session.request.limits, signal);
      signal.throwIfAborted();
      session.phase = 'ready';
    },

    async execute(handle, task, signal) {
      const session = await active(handle, signal);
      if (session.phase !== 'ready' || !['run', 'build', 'test'].includes(task)) throw new Error('Azure sandbox task unavailable.');
      session.phase = 'executing';
      const result = await transport.execute(session.nativeId, task, session.request.limits.maxOutputBytes, signal);
      signal.throwIfAborted();
      if (!['succeeded', 'failed', 'timed-out', 'cancelled'].includes(result.status) ||
          typeof result.output !== 'string' || typeof result.outputTruncated !== 'boolean' ||
          new TextEncoder().encode(result.output).byteLength > session.request.limits.maxOutputBytes) {
        throw new Error('Azure sandbox result exceeds its transport contract.');
      }
      session.phase = 'executed';
      return result;
    },

    async startPrivatePreview(handle, signal) {
      const session = await active(handle, signal);
      if (!transport.startPrivatePreview || session.phase !== 'ready') throw new Error('Private preview unavailable.');
      session.phase = 'executing';
      const receipt = await transport.startPrivatePreview(session.nativeId, WORKSPACE_PRIVATE_PREVIEW_PORT, signal);
      signal.throwIfAborted();
      if (receipt.nativeId !== session.nativeId || receipt.port !== WORKSPACE_PRIVATE_PREVIEW_PORT ||
          receipt.privateIngress !== true || !Number.isSafeInteger(receipt.expiresAt) ||
          receipt.expiresAt <= now() || receipt.expiresAt > handle.expiresAt) {
        throw new Error('Private preview receipt invalid.');
      }
      await active(handle, signal);
      session.phase = 'executed';
      return { port: receipt.port, expiresAt: receipt.expiresAt };
    },

    async preview() { throw new Error('Azure execution preview is unavailable for one-shot tasks.'); },

    async destroy(handle, signal) {
      const session = owned(handle);
      if (session.revoked) return;
      await revoke(session.request, signal);
      session.revoked = true;
    },

    revoke,
  };
}
