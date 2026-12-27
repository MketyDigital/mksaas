import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';

const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
  .refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const container = z.string().regex(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/);
export const studioTerminalUploadProof = z.strictObject({
  kind: z.literal('studio-terminal-upload-release-v1'),
  tenantId: id, projectId: id, contractId: id, sessionId: id, artifactId: id, revisionId: id,
  manifestSha256: digest, outputSha256: digest,
  account: z.string().regex(/^[a-z0-9]{3,24}$/), stagingContainer: container, artifactContainer: container,
  leaseToken: id, leaseExpiresAt: timestamp, grantExpiresAt: timestamp, sessionExpiresAt: timestamp,
  fencedAt: timestamp, writerFenceEvidenceRef: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/),
  allWritersFenced: z.literal(true),
}).refine(value => value.stagingContainer !== value.artifactContainer);
export type StudioTerminalUploadProof = z.infer<typeof studioTerminalUploadProof>;

/** Independent operator attestation, not a producer of cloud fencing evidence.
 * Verify the exact signed bytes, key pin and conservative post-expiry drain. */
export function verifyStudioTerminalUploadProof(input: {
  payload: Uint8Array; signature: Uint8Array; publicKey: Uint8Array; keySha256: string; now: Date;
}) {
  const { payload, signature, publicKey, keySha256, now } = input;
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  if (payload.byteLength < 1 || payload.byteLength > 16_000 || signature.byteLength !== 64 ||
      publicKey.byteLength < 1 || publicKey.byteLength > 4096 || !digest.safeParse(keySha256).success ||
      hash(publicKey) !== keySha256 || !Number.isFinite(now.getTime())) throw new Error('Terminal upload evidence unavailable.');
  const key = createPublicKey(Buffer.from(publicKey));
  if (key.asymmetricKeyType !== 'ed25519' || !verify(null, payload, key, signature)) throw new Error('Terminal upload signature unavailable.');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(payload);
  const proof = studioTerminalUploadProof.parse(JSON.parse(text));
  // Enforce a canonical representation, including key order; duplicate fields
  // cannot silently acquire a different meaning during JSON parsing.
  if (JSON.stringify(proof) !== text) throw new Error('Noncanonical terminal upload evidence.');
  const cutoff = Math.max(Date.parse(proof.leaseExpiresAt), Date.parse(proof.grantExpiresAt), Date.parse(proof.sessionExpiresAt)) + 3_600_000;
  const fenced = Date.parse(proof.fencedAt);
  if (fenced < cutoff || fenced > now.getTime() || now.getTime() - fenced > 86_400_000) throw new Error('Terminal upload fence unavailable.');
  return { proof, evidenceSha256: hash(payload), keySha256, signature: Buffer.from(signature).toString('base64') };
}
