import { claimJob, compareJobAdmission, type JobState, parseJobMessage, settleJob } from './job-delivery';
import {
  assertArtifactGrant,
  type PrivateArtifact,
  privateArtifactKey,
  verifyArtifactBytes,
} from './private-artifacts';

const revision = {
  product: 'ai-workspace' as const,
  tenantId: 'tenant-a',
  projectId: 'project-a',
  artifactId: 'artifact-a',
  revisionId: 'rev-a',
};
const artifact: PrivateArtifact = {
  revision,
  storage: 'azure-blob',
  sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
  byteLength: 5,
  contentType: 'text/plain',
};

describe('private artifact contracts', () => {
  it('creates an immutable revision key and rejects malformed paths', () => {
    expect(privateArtifactKey(revision)).toBe('private/v1/ai-workspace/tenant-a/project-a/artifact-a/rev-a');
    for (const artifactId of ['../other', 'file/name', 'a%2fb', 'file\\name', '']) {
      expect(() => privateArtifactKey({ ...revision, artifactId })).toThrow();
    }
  });

  it('binds grants to product, tenant, project, storage and a bounded lifetime', () => {
    const request = { artifact, expiresInSeconds: 60 };
    expect(() => assertArtifactGrant(revision, 'azure-blob', request)).not.toThrow();
    expect(() => assertArtifactGrant(revision, 'cloudflare-r2', request)).toThrow();
    for (const scope of [
      { ...revision, product: 'studio' as const },
      { ...revision, tenantId: 'tenant-b' },
      { ...revision, projectId: 'project-b' },
    ])
      expect(() => assertArtifactGrant(scope, 'azure-blob', request)).toThrow();
    expect(() => assertArtifactGrant(revision, 'azure-blob', { ...request, expiresInSeconds: 901 })).toThrow();
  });

  it('rejects a truncated body or a modified body of the same size', async () => {
    const bytes = new TextEncoder();
    await expect(verifyArtifactBytes(artifact, bytes.encode('hello').buffer)).resolves.toBeUndefined();
    await expect(verifyArtifactBytes(artifact, bytes.encode('hell').buffer)).rejects.toThrow('size');
    await expect(verifyArtifactBytes(artifact, bytes.encode('hallo').buffer)).rejects.toThrow('checksum');
  });
});

describe('durable job delivery contracts', () => {
  const policy = { maxAttempts: 2, leaseMs: 30, retryDelayMs: 10 };
  const queued: JobState = { status: 'queued', attempts: 0, availableAt: 100 };
  const first: JobState = { status: 'leased', attempts: 1, token: 'claim-a', expiresAt: 130 };

  it('parses only a versioned job lookup message', () => {
    const message = { version: 1, jobId: 'job-a' };
    expect(parseJobMessage(message)).toEqual(message);
    expect(() => parseJobMessage({ ...message, tenantId: 'tenant-a' })).toThrow();
    expect(() => parseJobMessage({ ...message, version: 2 })).toThrow();
  });

  it('distinguishes an identical request from token reuse and a different scope', () => {
    const admission = { scope: revision, operation: 'render', idempotencyKey: 'job-a', requestSha256: artifact.sha256 };
    expect(compareJobAdmission(admission, admission)).toBe('duplicate');
    expect(compareJobAdmission(admission, { ...admission, requestSha256: 'a'.repeat(64) })).toBe('conflict');
    expect(
      compareJobAdmission(admission, {
        ...admission,
        scope: { ...revision, product: 'studio' },
      }),
    ).toBe('distinct');
  });

  it('ignores duplicate delivery and stale settlement and reconciles uncertain outcomes', () => {
    expect(claimJob(queued, policy, 99, 'claim-a')).toBeNull();
    expect(claimJob(queued, policy, 100, 'claim-a')).toEqual(first);
    expect(claimJob(first, policy, 105, 'claim-b')).toBeNull();
    expect(settleJob(first, policy, 105, 'claim-b', 'completed')).toBeNull();
    expect(settleJob(first, policy, 130, 'claim-a', 'completed')).toBeNull();
    expect(claimJob(first, policy, 130, 'claim-b')).toEqual({ status: 'reconcile', attempts: 1, token: 'claim-a' });
    expect(settleJob(first, policy, 105, 'claim-a', 'unknown')).toEqual({
      status: 'reconcile',
      attempts: 1,
      token: 'claim-a',
    });
    expect(claimJob({ status: 'completed', attempts: 1 }, policy, 130, 'claim-b')).toBeNull();
  });

  it('retries only a confirmed non-dispatch and stops at the attempt limit', () => {
    const retry: JobState = { status: 'queued', attempts: 1, availableAt: 115 };
    const second: JobState = { status: 'leased', attempts: 2, token: 'claim-b', expiresAt: 145 };
    expect(settleJob(first, policy, 105, 'claim-a', 'not-dispatched')).toEqual(retry);
    expect(claimJob(retry, policy, 114, 'claim-b')).toBeNull();
    expect(claimJob(retry, policy, 115, 'claim-b')).toEqual(second);
    expect(settleJob(second, policy, 120, 'claim-b', 'not-dispatched')).toEqual({ status: 'failed', attempts: 2 });
  });
});
