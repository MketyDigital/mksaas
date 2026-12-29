import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex } from '@noble/hashes/utils';

import type { StaticHostingTransport } from './hosting-contracts';
import { builderResponseHeaders, type StaticSiteArtifact } from './static-site-artifact';

interface CloudflareEnvelope<T> {
  success?: boolean;
  result?: T;
  errors?: Array<{ code?: number }>;
}

export type CloudflarePagesTransport = StaticHostingTransport;

function digest(path: string, value: string) {
  // Match Wrangler Pages hashFile: base64 payload plus the original extension.
  const name = path.split('/').pop()!;
  const extension = name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.') + 1) : '';
  return bytesToHex(blake3(base64(value) + extension)).slice(0, 32);
}

function base64(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export class CloudflarePagesApiTransport implements CloudflarePagesTransport {
  private readonly apiBase = 'https://api.cloudflare.com/client/v4';

  constructor(private readonly config: { accountId: string; apiToken: string; fetcher?: typeof fetch }) {
    if (!/^[a-f0-9]{32}$/i.test(config.accountId.trim())) throw new Error('Cloudflare account id is invalid.');
    if (!config.apiToken.trim()) throw new Error('Cloudflare API token is required.');
  }

  private get fetcher() {
    return this.config.fetcher ?? fetch;
  }
  private path(suffix: string) {
    return `/accounts/${encodeURIComponent(this.config.accountId)}/pages${suffix}`;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    options: { allowNotFound?: boolean; token?: string } = {},
  ): Promise<T | null> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${options.token ?? this.config.apiToken}`);
    headers.set('Accept', 'application/json');
    const response = await this.fetcher(`${this.apiBase}${path}`, { ...init, headers });
    const payload = (await response.json().catch(() => null)) as CloudflareEnvelope<T> | null;
    if (options.allowNotFound && response.status === 404) return null;
    if (!response.ok || payload?.success !== true || payload.result === undefined) {
      const codes = payload?.errors
        ?.map((error) => error.code)
        .filter((code): code is number => Number.isInteger(code))
        .slice(0, 3);
      const providerCode = codes?.length ? `, Cloudflare code ${codes.join(',')}` : '';
      throw new Error(`Cloudflare Pages deployment failed (HTTP ${response.status}${providerCode}).`);
    }
    return payload.result;
  }

  private async ensureProject(projectName: string) {
    const path = this.path(`/projects/${encodeURIComponent(projectName)}`);
    const existing = await this.request<{ name?: string; production_branch?: string }>(
      path,
      {},
      { allowNotFound: true },
    );
    if (existing) return existing;
    const created = await this.request<{ name?: string; production_branch?: string }>(this.path('/projects'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: projectName, production_branch: 'main' }),
    });
    if (!created?.name) throw new Error('Cloudflare Pages project could not be created.');
    return created;
  }

  async deploy(input: { projectName: string; artifact: StaticSiteArtifact; releaseRef: string }) {
    if (!/^[a-z0-9][a-z0-9-]{1,56}[a-z0-9]$/.test(input.projectName))
      throw new Error('Static site project name is invalid.');
    const files = input.artifact.files.filter((file) => file.path !== '_headers');
    const headers = input.artifact.files.filter((file) => file.path === '_headers');
    if (headers.length > 1 || (headers.length && headers[0]!.content !== builderResponseHeaders)) {
      throw new Error('Unsupported Pages response headers.');
    }
    const hashes = files.map((file) => digest(file.path, file.content));
    const types = new Map<string, string>();
    for (const [index, hash] of hashes.entries()) {
      const type = files[index]!.contentType;
      if (types.has(hash) && types.get(hash) !== type) throw new Error('Conflicting Pages asset types.');
      types.set(hash, type);
    }
    const project = await this.ensureProject(input.projectName);
    const { jwt } =
      (await this.request<{ jwt?: string }>(
        `/accounts/${encodeURIComponent(this.config.accountId)}/pages/projects/${encodeURIComponent(input.projectName)}/upload-token`,
      )) ?? {};
    if (!jwt) throw new Error('Cloudflare Pages did not issue an asset upload token.');
    const missing = await this.request<string[]>(
      '/pages/assets/check-missing',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hashes: [...types.keys()] }),
      },
      { token: jwt },
    );
    if (!Array.isArray(missing)) throw new Error('Cloudflare Pages asset check returned an invalid response.');
    const missingHashes = new Set(missing);
    if ([...missingHashes].some((hash) => !hashes.includes(hash)))
      throw new Error('Cloudflare Pages requested an unknown asset.');
    if (missingHashes.size) {
      const uploadPayload: Array<{ key: string; value: string; metadata: { contentType: string }; base64: true }> = [];
      for (const [index, hash] of hashes.entries()) {
        const file = files[index]!;
        if (missingHashes.delete(hash))
          uploadPayload.push({
            key: hash,
            value: base64(file.content),
            metadata: { contentType: file.contentType },
            base64: true,
          });
      }
      await this.request<unknown>(
        '/pages/assets/upload',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(uploadPayload),
        },
        { token: jwt },
      );
    }
    const manifest = Object.fromEntries(files.map((file, index) => [`/${file.path}`, hashes[index]]));
    const deploymentForm = new FormData();
    if (headers.length) deploymentForm.set('_headers', new Blob([builderResponseHeaders]), '_headers');
    deploymentForm.set('manifest', JSON.stringify(manifest));
    deploymentForm.set('branch', project.production_branch || 'main');
    deploymentForm.set('commit_message', input.releaseRef.slice(0, 160));
    const deployment = await this.request<{ id?: string; url?: string }>(
      this.path(`/projects/${encodeURIComponent(input.projectName)}/deployments`),
      {
        method: 'POST',
        body: deploymentForm,
      },
    );
    if (!deployment?.id || !deployment.url) {
      throw new Error('Cloudflare Pages did not return a valid deployment URL.');
    }
    const url = new URL(deployment.url);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.pages.dev')) {
      throw new Error('Cloudflare Pages did not return a valid deployment URL.');
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const status = await this.request<{ latest_stage?: { name?: string; status?: string } }>(
        this.path(
          `/projects/${encodeURIComponent(input.projectName)}/deployments/${encodeURIComponent(deployment.id)}`,
        ),
      );
      const stage = status?.latest_stage;
      if (stage?.status === 'failure') throw new Error('Cloudflare Pages production deployment failed.');
      if (stage?.name === 'deploy' && stage.status === 'success') {
        return { id: deployment.id, url: url.toString() };
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    throw new Error('Cloudflare Pages production deployment did not finish in time.');
  }

  async deleteProject(projectName: string) {
    if (!/^[a-z0-9][a-z0-9-]{1,56}[a-z0-9]$/.test(projectName)) {
      throw new Error('Static site project name is invalid.');
    }
    await this.request<unknown>(
      this.path(`/projects/${encodeURIComponent(projectName)}`),
      { method: 'DELETE' },
      { allowNotFound: true },
    );
  }
}
