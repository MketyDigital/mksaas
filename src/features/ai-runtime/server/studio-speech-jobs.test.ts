/** @jest-environment node */
import { prepareStudioSpeechJob } from './studio-speech-jobs';

const ids = {
  tenantId: '11111111-1111-4111-8111-111111111111', projectId: '22222222-2222-4222-8222-222222222222',
  contractId: '33333333-3333-4333-8333-333333333333', operationKey: '44444444-4444-4444-8444-444444444444',
  requestedBy: '55555555-5555-4555-8555-555555555555', engagementId: '66666666-6666-4666-8666-666666666666',
  artifactId: '77777777-7777-4777-8777-777777777777', revisionId: '88888888-8888-4888-8888-888888888888',
  rightsDecisionId: '99999999-9999-4999-8999-999999999999',
};
const base = { requestedBy: ids.requestedBy, engagementId: ids.engagementId, termsSha256: 'a'.repeat(64), rateVersion: 'r1' };
const scope = { tenantId: ids.tenantId, projectId: ids.projectId, contractId: ids.contractId, operationKey: ids.operationKey };
const speech = { ...scope, capability: 'speech-synthesis', text: 'Hello', voice: 'en-US-TestNeural', format: 'wav' };

test('speech plans bind command, agreement and requester without accepting a source for synthesis', async () => {
  const plan = await prepareStudioSpeechJob({ ...base, command: speech, source: null });
  const changed = await prepareStudioSpeechJob({ ...base, command: { ...speech, text: 'Changed' }, source: null });
  expect(plan.admission.idempotencyKey).toBe(changed.admission.idempotencyKey);
  expect(plan.planSha256).not.toBe(changed.planSha256);
  expect(plan.inputs.artifacts).toEqual([]);
  await expect(prepareStudioSpeechJob({ ...base, command: speech, source: {
    revisionId: ids.revisionId, rightsDecisionId: ids.rightsDecisionId, sha256: 'b'.repeat(64),
  } })).rejects.toThrow('source mismatch');
});

test('transcription requires an immutable pinned source and isolates requester identities', async () => {
  const command = { ...scope, capability: 'transcription', artifactId: ids.artifactId };
  const source = { revisionId: ids.revisionId, rightsDecisionId: ids.rightsDecisionId, sha256: 'b'.repeat(64) };
  await expect(prepareStudioSpeechJob({ ...base, command, source: null })).rejects.toThrow('source mismatch');
  const plan = await prepareStudioSpeechJob({ ...base, command, source });
  expect(plan.inputs.artifacts).toEqual([{ role: 'source', artifactId: ids.artifactId,
    revisionId: ids.revisionId, sha256: source.sha256 }]);
  const other = await prepareStudioSpeechJob({ ...base, requestedBy: ids.artifactId, command, source });
  expect(other.admission.idempotencyKey).not.toBe(plan.admission.idempotencyKey);
});
