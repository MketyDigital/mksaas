import { CloudflarePagesApiTransport } from '../src/features/deploy/server/providers/cloudflare-pages';
import { parseStaticSiteArtifact } from '../src/features/deploy/server/providers/static-site-artifact';

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? '';
const apiToken = process.env.CLOUDFLARE_API_TOKEN ?? '';
const runId = process.env.GITHUB_RUN_ID ?? '';

if (!accountId || !apiToken || !/^\d{1,20}$/.test(runId)) {
  throw new Error('Cloudflare Pages smoke requires account credentials and a GitHub Actions run id.');
}

const projectName = `mkety-pages-smoke-${runId}`;
const marker = `Mkety Pages provider smoke ${runId}`;
const transport = new CloudflarePagesApiTransport({ accountId, apiToken });
const artifact = parseStaticSiteArtifact({
  files: [
    {
      path: 'index.html',
      content: `<!doctype html><meta charset="utf-8"><title>Pages smoke</title><h1>${marker}</h1>`,
      contentType: 'text/html; charset=utf-8',
    },
  ],
});

let deploymentUrl = '';
let deploymentFailed = false;
try {
  const deployment = await transport.deploy({ projectName, artifact, releaseRef: marker });
  deploymentUrl = deployment.url;
  let verified = false;
  let lastObservation = 'no response';
  const urls = [deployment.url, `https://${projectName}.pages.dev/`];
  for (const url of urls) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
        const html = await response.text();
        if (response.ok && html.includes(marker)) {
          verified = true;
          deploymentUrl = url;
          break;
        }
        lastObservation = `${new URL(url).hostname} HTTP ${response.status}`;
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'cause' in error && error.cause && typeof error.cause === 'object' &&
          'code' in error.cause && typeof error.cause.code === 'string' && /^[A-Z0-9_]+$/.test(error.cause.code)
            ? error.cause.code
            : '';
        lastObservation = `${new URL(url).hostname} TLS/network${code ? ` (${code})` : ''}`;
      }
      if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 2_000 * (attempt + 1)));
    }
    if (verified) break;
  }
  if (!verified) {
    throw new Error(`Cloudflare Pages smoke could not verify the deployed test page (${lastObservation}).`);
  }
  console.log(`Cloudflare Pages smoke passed: ${deployment.url}`);
} catch (error) {
  deploymentFailed = true;
  throw error;
} finally {
  try {
    await transport.deleteProject(projectName);
    console.log(`Removed temporary Pages project ${projectName}${deploymentUrl ? ` (${deploymentUrl})` : ''}.`);
  } catch (error) {
    if (!deploymentFailed) throw error;
    console.warn(`Could not remove temporary Pages project ${projectName}; provider smoke already failed.`);
  }
}
