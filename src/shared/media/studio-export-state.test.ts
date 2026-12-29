/** @jest-environment node */
import { requireStudioExportTransition, studioExportState } from './studio-export-state';

it('pins the exact attempt, byte ceiling, digest and immutable version across publication', () => {
  const reserved = studioExportState.parse({ phase: 'reserved', attemptId: crypto.randomUUID(), artifactId: crypto.randomUUID(),
    revisionId: crypto.randomUUID(), leaseToken: crypto.randomUUID(), policyId: crypto.randomUUID(), planSha256: 'a'.repeat(64), maxBytes: 5_000_000_000 });
  const manifest = { version: 2 as const, contentType: 'video/mp4' as const, sha256: 'b'.repeat(64), byteLength: 5_000_000_000,
    chunkSha256: Array<string>(625).fill('c'.repeat(64)) };
  const staged = requireStudioExportTransition(reserved, { ...reserved, phase: 'staged', manifest });
  const versionId = '2026-12-27T11:32:09.1234567Z';
  const verified = requireStudioExportTransition(staged, { ...reserved, phase: 'verified', manifest, versionId });
  expect(requireStudioExportTransition(verified, { ...reserved, phase: 'published', manifest, versionId }).phase).toBe('published');
  expect(() => requireStudioExportTransition(reserved, { ...reserved, phase: 'verified', manifest, versionId })).toThrow();
  expect(() => requireStudioExportTransition(staged, { ...reserved, phase: 'verified', manifest: { ...manifest, sha256: 'd'.repeat(64) }, versionId })).toThrow();
  expect(() => requireStudioExportTransition(verified, { ...reserved, phase: 'published', manifest, versionId: '2026-12-28T11:32:09.1234567Z' })).toThrow();
  expect(() => studioExportState.parse({ ...reserved, phase: 'staged', maxBytes: 1, manifest })).toThrow();
});
