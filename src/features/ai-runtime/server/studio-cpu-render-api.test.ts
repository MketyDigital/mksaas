import { prepareStudioRenderCommand } from './studio-cpu-render-api';

const scope = { tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222', contractId: '33333333-3333-4333-8333-333333333333' };
const ref = { artifactId: '44444444-4444-4444-8444-444444444444', probeJobId: '55555555-5555-4555-8555-555555555555' };
const source = { artifactId: ref.artifactId, revisionId: '66666666-6666-4666-8666-666666666666',
  rightsDecisionId: '77777777-7777-4777-8777-777777777777', sha256: 'a'.repeat(64),
  durationMs: 2000, contentType: 'video/mp4' as const };
const request = { operation: 'trim', source: ref, startMs: 250, endMs: 1250 };
test('derives the pinned render plan and duration from trusted inspection', async () => {
  const resolve = jest.fn().mockResolvedValue(source);
  const prepared = await prepareStudioRenderCommand({ ...scope, request }, resolve);
  expect(resolve).toHaveBeenCalledWith(scope, ref);
  expect(prepared.plan.request).toEqual({ ...request, source: {
    artifactId: source.artifactId, revisionId: source.revisionId, rightsDecisionId: source.rightsDecisionId,
    sha256: source.sha256, durationMs: source.durationMs,
  } });
});
test('rejects customer-provided provenance, URLs and nonallowlisted operations', async () => {
  const resolve = jest.fn();
  await expect(prepareStudioRenderCommand({ ...scope, request: { ...request,
    source: { ...ref, durationMs: 2000 } } }, resolve)).rejects.toThrow();
  await expect(prepareStudioRenderCommand({ ...scope, request: { ...request, url: 'https://example.test' } }, resolve)).rejects.toThrow();
  await expect(prepareStudioRenderCommand({ ...scope, request: { operation: 'shell', source: ref } }, resolve)).rejects.toThrow();
  expect(resolve).not.toHaveBeenCalled();
});
test('rejects wrong source identity, media type and out-of-range operations', async () => {
  const resolve = jest.fn().mockResolvedValueOnce({ ...source, artifactId: scope.contractId })
    .mockResolvedValueOnce({ ...source, contentType: 'audio/wav' }).mockResolvedValueOnce(source);
  await expect(prepareStudioRenderCommand({ ...scope, request }, resolve)).rejects.toThrow('video unavailable');
  await expect(prepareStudioRenderCommand({ ...scope, request }, resolve)).rejects.toThrow('video unavailable');
  await expect(prepareStudioRenderCommand({ ...scope, request: { ...request, endMs: 3000 } }, resolve)).rejects.toThrow('Invalid trim interval');
});
