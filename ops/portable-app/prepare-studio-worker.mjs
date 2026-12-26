import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const idPattern = /^[a-f0-9]{32}$/;
const buildKeys = ['main', 'compatibility_date', 'compatibility_flags', 'assets', 'rules', 'no_bundle',
  'find_additional_modules', 'base_dir', 'minify', 'preserve_file_names', 'upload_source_maps'];

/** Build-only independent package. No inherited platform secrets, routes, queues or service bindings. */
export function studioWorkerConfig(source, hyperdriveId) {
  if (source.name !== 'mkety-platform' || typeof source.main !== 'string' || !source.main ||
      !Array.isArray(source.compatibility_flags) || !source.compatibility_flags.includes('nodejs_compat') ||
      !idPattern.test(hyperdriveId ?? '')) throw new Error('Invalid Studio package input.');
  const config = Object.fromEntries(buildKeys.filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]));
  return {
    ...config,
    name: 'mkety-studio',
    workers_dev: false,
    preview_urls: false,
    keep_vars: false,
    observability: { enabled: true },
    version_metadata: { binding: 'CF_VERSION_METADATA' },
    ...(source.images?.binding === 'IMAGES' ? { images: { binding: 'IMAGES' } } : {}),
    hyperdrive: [{ binding: 'MKETY_DB', id: hyperdriveId }],
    vars: {
      MKETY_DEPLOYMENT_ROLE: 'studio',
      MKETY_STUDIO_PORTAL_ENABLED: 'false',
      MKETY_STUDIO_AUTH_ENABLED: 'false',
      MKETY_STUDIO_CAPABILITIES_ENABLED: 'false',
      MKETY_STUDIO_EXTENDED_UPLOADS_ENABLED: 'false',
      MKETY_SHARED_JOB_FUNCTIONS_ENABLED: 'false',
      MKETY_PUBLIC_AI_ENABLED: 'false',
    },
  };
}

export function prepareStudioWorker(dist, id) {
  const candidates = readdirSync(dist, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name !== 'client')
    .map(entry => join(dist, entry.name, 'wrangler.json'))
    .filter(existsSync)
    .map(path => ({ path, source: JSON.parse(readFileSync(path, 'utf8')) }))
    .filter(({ source }) => source.name === 'mkety-platform' && typeof source.main === 'string');
  if (candidates.length !== 1) throw new Error('Expected exactly one generated platform server configuration.');
  const { path, source } = candidates[0];
  if (basename(path) !== 'wrangler.json' || !existsSync(resolve(dirname(path), source.main))) throw new Error('Missing generated server entry.');
  const output = join(dirname(path), 'wrangler.studio.json');
  writeFileSync(output, JSON.stringify(studioWorkerConfig(source, id), null, 2) + '\n', { flag: 'wx' });
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 4) throw new Error('Usage: node prepare-studio-worker.mjs dist HYPERDRIVE_ID');
  console.log(prepareStudioWorker(process.argv[2], process.argv[3]));
}
