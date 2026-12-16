import type { PrivateArtifactReadSigner } from './private-artifact-grants';

interface DelegationKey {
  objectId: string;
  tenantId: string;
  startsAt: string;
  expiresAt: string;
  service: 'b';
  version: string;
  value: string;
}

const SAS_VERSION = '2023-11-03';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The server obtains a user delegation key for this account using its Azure identity. */
export function createAzureBlobReadSigner(config: {
  account: string;
  container: string;
  getDelegationKey(signal: AbortSignal): Promise<DelegationKey>;
}): PrivateArtifactReadSigner {
  if (
    !/^[a-z0-9]{3,24}$/.test(config.account) ||
    !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.container)
  ) {
    throw new Error('Invalid Azure private storage configuration.');
  }
  return {
    provider: 'azure-blob',
    async signRead(path, expiresInSeconds, signal) {
      if (
        !/^private\/v1\/(ai-workspace|studio|factsport-tv)(\/[a-z0-9][a-z0-9_-]{0,127}){4}$/.test(path) ||
        !Number.isInteger(expiresInSeconds) ||
        expiresInSeconds < 1 ||
        expiresInSeconds > 900
      ) {
        throw new Error('Invalid Azure artifact signing request.');
      }
      signal.throwIfAborted();
      const key = await config.getDelegationKey(signal);
      signal.throwIfAborted();
      const now = Date.now();
      const expiry = now + expiresInSeconds * 1000;
      if (
        !UUID.test(key.objectId) ||
        !UUID.test(key.tenantId) ||
        key.service !== 'b' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(key.version) ||
        ![key.startsAt, key.expiresAt].every(
          (date) =>
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(date) && Number.isFinite(Date.parse(date)),
        ) ||
        Date.parse(key.startsAt) > now ||
        Date.parse(key.expiresAt) < expiry
      ) {
        throw new Error('Azure delegation key is unavailable for the requested lifetime.');
      }
      const canonical = `/blob/${config.account}/${config.container}/${path}`;
      const se = new Date(expiry).toISOString();
      const parameters = new URLSearchParams({
        sp: 'r',
        se,
        skoid: key.objectId,
        sktid: key.tenantId,
        skt: key.startsAt,
        ske: key.expiresAt,
        sks: key.service,
        skv: key.version,
        spr: 'https',
        sv: SAS_VERSION,
        sr: 'b',
        rscc: 'private, no-store',
        rscd: 'attachment',
      });
      // Azure user-delegation SAS layout for storage versions 2020-12-06 through 2023-11-03.
      const fields = [
        'r',
        '',
        se,
        canonical,
        key.objectId,
        key.tenantId,
        key.startsAt,
        key.expiresAt,
        key.service,
        key.version,
        '',
        '',
        '',
        '',
        'https',
        SAS_VERSION,
        'b',
        '',
        '',
        'private, no-store',
        'attachment',
        '',
        '',
        '',
      ];
      const secret = Uint8Array.from(atob(key.value), (byte) => byte.charCodeAt(0));
      if (secret.byteLength !== 32) throw new Error('Invalid Azure delegation key.');
      const signingKey = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, [
        'sign',
      ]);
      const signature = new Uint8Array(
        await crypto.subtle.sign('HMAC', signingKey, new TextEncoder().encode(fields.join('\n'))),
      );
      parameters.set('sig', btoa(String.fromCharCode(...signature)));
      signal.throwIfAborted();
      return `https://${config.account}.blob.core.windows.net/${config.container}/${path}?${parameters}`;
    },
  };
}
