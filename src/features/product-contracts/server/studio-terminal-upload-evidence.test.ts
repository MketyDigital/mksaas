/** @jest-environment node */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';

import { studioTerminalUploadProof, verifyStudioTerminalUploadProof } from './studio-terminal-upload-evidence';

it('requires signed canonical, exact-key, post-drain fencing evidence', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = Buffer.from(publicKey.export({ type: 'spki', format: 'pem' }));
  const keySha256 = createHash('sha256').update(pem).digest('hex');
  const expired = '2026-12-26T09:00:00.000Z';
  const now = new Date('2026-12-26T11:00:00.000Z');
  const proof = studioTerminalUploadProof.parse({
    kind: 'studio-terminal-upload-release-v1', tenantId: crypto.randomUUID(), projectId: crypto.randomUUID(),
    contractId: crypto.randomUUID(), sessionId: crypto.randomUUID(), artifactId: crypto.randomUUID(), revisionId: crypto.randomUUID(),
    manifestSha256: 'a'.repeat(64), outputSha256: 'b'.repeat(64), account: 'fixture', stagingContainer: 'staging', artifactContainer: 'media',
    leaseToken: crypto.randomUUID(), leaseExpiresAt: expired, grantExpiresAt: expired, sessionExpiresAt: expired,
    fencedAt: '2026-12-26T10:01:00.000Z', writerFenceEvidenceRef: 'ops:fixture', allWritersFenced: true,
  });
  const payload = Buffer.from(JSON.stringify(proof));
  const signature = sign(null, payload, privateKey);
  const input = { payload, signature, publicKey: pem, keySha256, now };
  expect(verifyStudioTerminalUploadProof(input).proof).toEqual(proof);
  expect(() => verifyStudioTerminalUploadProof({ ...input, keySha256: 'c'.repeat(64) })).toThrow();
  expect(() => verifyStudioTerminalUploadProof({ ...input, payload: Buffer.from(JSON.stringify({ ...proof, sessionId: crypto.randomUUID() })) })).toThrow();
  const premature = Buffer.from(JSON.stringify({ ...proof, fencedAt: expired }));
  expect(() => verifyStudioTerminalUploadProof({ ...input, payload: premature, signature: sign(null, premature, privateKey) })).toThrow('fence');
  const duplicate = Buffer.from(payload.toString().replace('"allWritersFenced":true', '"allWritersFenced":false,"allWritersFenced":true'));
  expect(() => verifyStudioTerminalUploadProof({ ...input, payload: duplicate, signature: sign(null, duplicate, privateKey) })).toThrow('canonical');
});
