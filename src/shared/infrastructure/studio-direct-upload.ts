import { z } from 'zod';

// A grant is scoped to one staging object. It never names a final artifact.
export const studioDirectUploadGrant = z.strictObject({
  provider: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  sessionId: z.uuid(),
  url: z.url(),
  expiresAt: z.iso.datetime(),
});
export type StudioDirectUploadGrant = z.infer<typeof studioDirectUploadGrant>;

/** Fixed-width block IDs stay stable across retries and have equal byte lengths. */
export function studioDirectBlockId(index: number) {
  if (!Number.isInteger(index) || index < 0 || index >= 3750) throw new Error('Invalid block index.');
  return btoa('mkety-v2-' + String(index).padStart(4, '0'));
}

export function studioStagingPath(tenantId: string, sessionId: string) {
  if (!z.uuid().safeParse(tenantId).success || !z.uuid().safeParse(sessionId).success) {
    throw new Error('Invalid upload identity.');
  }
  return 'studio-v2/' + tenantId.toLowerCase() + '/' + sessionId.toLowerCase();
}

/** Reject unexpected endpoints, paths and broad SAS permissions before sending bytes. */
export function assertAzureStudioGrant(raw: unknown, now = Date.now()) {
  const grant = studioDirectUploadGrant.parse(raw);
  const url = new URL(grant.url);
  const path = /^\/[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]\/studio-v2\/([a-f0-9-]{36})\/([a-f0-9-]{36})$/.exec(url.pathname);
  const expiry = Date.parse(grant.expiresAt);
  if (grant.provider !== 'azure-blob' || url.protocol !== 'https:' || !/^[a-z0-9]{3,24}\.blob\.core\.windows\.net$/.test(url.hostname) ||
      url.port || url.username || url.password || url.hash || !path ||
      studioStagingPath(path[1]!, path[2]!) !== 'studio-v2/' + path[1] + '/' + grant.sessionId.toLowerCase() ||
      url.searchParams.get('sp') !== 'w' || url.searchParams.get('sr') !== 'b' ||
      url.searchParams.get('spr') !== 'https' || !url.searchParams.get('sig') ||
      Date.parse(url.searchParams.get('se') ?? '') !== expiry || !Number.isFinite(expiry) ||
      expiry <= now || expiry > now + 16 * 60_000) throw new Error('Upload grant unavailable.');
  return { ...grant, url: url.toString() };
}

/** Direct MP4 transfer is one release gate, not a small-file fallback. */
export function studioDirectMediaEnabled() {
  return process.env.MKETY_STUDIO_DIRECT_MEDIA_ENABLED === 'true' &&
    process.env.MKETY_STUDIO_LARGE_UPLOAD_SESSIONS_ENABLED === 'true';
}
