import type { StaticSiteArtifact } from './static-site-artifact';

export type StaticHostingProvider = 'cloudflare-pages' | 'azure-static-web-apps';

export interface StaticHostingTransport {
  deploy(input: {
    projectName: string;
    artifact: StaticSiteArtifact;
    releaseRef: string;
  }): Promise<{ id: string; url: string }>;
}

export type ApplicationHostingTarget =
  | { runtime: 'node-oci'; imageDigest: `sha256:${string}`; port: number }
  | { runtime: 'cloudflare-worker'; bundleSha256: string; compatibilityDate: string };

export function validateApplicationHostingTarget(target: ApplicationHostingTarget): void {
  if (target.runtime === 'node-oci') {
    if (
      !/^sha256:[0-9a-f]{64}$/.test(target.imageDigest) ||
      !Number.isInteger(target.port) ||
      target.port < 1 ||
      target.port > 65535
    ) {
      throw new Error('Invalid Node OCI hosting target.');
    }
    return;
  }
  if (
    !/^[0-9a-f]{64}$/.test(target.bundleSha256) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(target.compatibilityDate) ||
    new Date(target.compatibilityDate).toJSON()?.slice(0, 10) !== target.compatibilityDate
  ) {
    throw new Error('Invalid Cloudflare Worker hosting target.');
  }
}
