import { type ArtifactScope, type PrivateArtifact, privateArtifactKey } from '../infrastructure/private-artifacts';

export interface SandboxScope extends ArtifactScope {
  userId: string;
}

export type SandboxTask = 'run' | 'build' | 'test';

export interface SandboxLimits {
  cpuMillicores: number;
  memoryMiB: number;
  idleSeconds: number;
  sessionSeconds: number;
  maxOutputBytes: number;
  maxSourceBytes: number;
  maxExtractedBytes: number;
}

export interface SandboxRequest {
  sandboxId: string;
  scope: SandboxScope;
  source: PrivateArtifact;
  limits: SandboxLimits;
}

export interface SandboxHandle {
  sandboxId: string;
  scope: SandboxScope;
  provider: string;
  providerVersion: string;
  expiresAt: number;
}

export interface SandboxTaskResult {
  status: 'succeeded' | 'failed' | 'timed-out' | 'cancelled';
  output: string;
  outputTruncated: boolean;
}

export interface SandboxPreview {
  url: string;
  expiresAt: number;
}

export interface SandboxPrivatePreview {
  port: number;
  expiresAt: number;
}

export const WORKSPACE_PRIVATE_PREVIEW_PORT = 3000;

export interface CpuSandboxAdapter {
  readonly provider: string;
  readonly version: string;
  /** Create or return one session for this sandboxId and exact request.
   * Replays must not allocate another session or copy ambient platform credentials.
   */
  create(request: SandboxRequest, signal: AbortSignal): Promise<SandboxHandle>;
  /** Restore verified ZIP bytes as the complete workspace on retries.
   * Reject traversal, links, collisions and expansion beyond limits.maxExtractedBytes.
   */
  restore(
    handle: SandboxHandle,
    bytes: Uint8Array<ArrayBuffer>,
    limits: SandboxLimits,
    signal: AbortSignal,
  ): Promise<void>;
  execute(handle: SandboxHandle, task: SandboxTask, signal: AbortSignal): Promise<SandboxTaskResult>;
  preview(handle: SandboxHandle, port: number, signal: AbortSignal): Promise<SandboxPreview>;
  /** Start a fixed runner with private ingress only; never publish a guest URL. */
  startPrivatePreview?(handle: SandboxHandle, signal: AbortSignal): Promise<SandboxPrivatePreview>;
  /** Revoke preview access and destroy the session. Retrying an already destroyed session succeeds. */
  destroy(handle: SandboxHandle, signal: AbortSignal): Promise<void>;
}

// The current customer execution source is a canonical saved builder ZIP.
export const MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES = 2_000_000;
export const MAX_SANDBOX_SOURCE_BYTES = 50_000_000;
export const MAX_SANDBOX_EXTRACTED_BYTES = 200_000_000;

export const DEFAULT_SANDBOX_LIMITS: Readonly<SandboxLimits> = Object.freeze({
  cpuMillicores: 1000,
  memoryMiB: 2048,
  idleSeconds: 120,
  sessionSeconds: 600,
  maxOutputBytes: 65_536,
  maxSourceBytes: MAX_SANDBOX_SOURCE_BYTES,
  maxExtractedBytes: MAX_SANDBOX_EXTRACTED_BYTES,
});

function sameProject(scope: ArtifactScope, revision: ArtifactScope) {
  return (
    scope.product === revision.product && scope.tenantId === revision.tenantId && scope.projectId === revision.projectId
  );
}

function boundedInteger(value: number, maximum: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= maximum;
}

export function assertSandboxRequest(request: SandboxRequest): void {
  const { limits, scope, source, sandboxId } = request;
  privateArtifactKey(source.revision);
  if (
    scope.product !== 'ai-workspace' ||
    !scope.userId ||
    !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(sandboxId) ||
    !sameProject(scope, source.revision) ||
    !/^[a-f0-9]{64}$/.test(source.sha256) ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 1
  ) {
    throw new Error('Sandbox source or scope is invalid.');
  }
  if (
    !boundedInteger(limits.cpuMillicores, 2000) ||
    !boundedInteger(limits.memoryMiB, 4096) ||
    !boundedInteger(limits.sessionSeconds, 1800) ||
    !boundedInteger(limits.idleSeconds, limits.sessionSeconds) ||
    !boundedInteger(limits.maxOutputBytes, 65_536) ||
    !boundedInteger(limits.maxSourceBytes, MAX_SANDBOX_SOURCE_BYTES) ||
    !boundedInteger(limits.maxExtractedBytes, MAX_SANDBOX_EXTRACTED_BYTES) ||
    source.byteLength > limits.maxSourceBytes
  ) {
    throw new Error('Sandbox resource limits are invalid.');
  }
}

export function assertSandboxHandle(
  request: Pick<SandboxRequest, 'scope' | 'sandboxId'>,
  adapter: Pick<CpuSandboxAdapter, 'provider' | 'version'>,
  handle: SandboxHandle,
): void {
  if (
    !sameProject(request.scope, handle.scope) ||
    handle.scope.userId !== request.scope.userId ||
    request.sandboxId !== handle.sandboxId ||
    adapter.provider !== handle.provider ||
    adapter.version !== handle.providerVersion
  ) {
    throw new Error('Sandbox handle does not belong to this execution.');
  }
}

export function assertSandboxActive(handle: SandboxHandle, now: number): void {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(handle.expiresAt) || now >= handle.expiresAt) {
    throw new Error('Sandbox session has expired.');
  }
}

export function assertSandboxPreview(
  handle: SandboxHandle,
  preview: SandboxPreview,
  expectedOrigin: string,
  now: number,
): void {
  assertSandboxActive(handle, now);
  const url = new URL(preview.url);
  if (
    url.protocol !== 'https:' ||
    url.origin !== expectedOrigin ||
    url.username ||
    url.password ||
    !Number.isSafeInteger(preview.expiresAt) ||
    preview.expiresAt <= now ||
    preview.expiresAt > handle.expiresAt
  ) {
    throw new Error('Sandbox preview does not meet the configured access policy.');
  }
}
