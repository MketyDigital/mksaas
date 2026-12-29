import { createHash } from 'node:crypto';

export function studioCapabilityRequestKey(projectId: string, operationKey: string) {
  return 'capability:' + createHash('sha256').update(JSON.stringify([projectId, operationKey])).digest('hex');
}

export const STUDIO_GENERATED_OUTPUT_PREFIX = 'studio-output:';

export function isStudioGeneratedCapability(capability: string) {
  return capability === 'image' || capability === 'speech-synthesis' || capability === 'video-generation';
}

export function studioGeneratedOutputKey(contractId: string, requestKey: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(contractId) ||
    !/^capability:[a-f0-9]{64}$/.test(requestKey)) throw new Error('Invalid Studio generated output identity.');
  return STUDIO_GENERATED_OUTPUT_PREFIX + contractId + ':' + requestKey.slice('capability:'.length);
}

export function studioGeneratedRequestKey(contractId: string, outputKey: string) {
  const prefix = STUDIO_GENERATED_OUTPUT_PREFIX + contractId + ':';
  const hash = outputKey.startsWith(prefix) ? outputKey.slice(prefix.length) : '';
  return /^[a-f0-9]{64}$/.test(hash) ? 'capability:' + hash : null;
}

/** Undispatched video hold; never a provider request or generated-output key. */
export function studioVideoQueueKey(jobId: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(jobId)) throw new Error('Invalid Studio video job identity.');
  return 'video-queue:' + jobId;
}
