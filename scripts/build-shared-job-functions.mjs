import { build } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const worker = resolve(root, 'workers/shared-jobs');
const output = resolve(root, 'dist/shared-job-functions');
await mkdir(output, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: [resolve(worker, 'src/index.ts')],
  outfile: resolve(output, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  alias: {
    '@/shared/runtime/worker-bindings': resolve(worker, 'src/worker-bindings.ts'),
  },
  external: ['@azure/functions', '@azure/identity'],
});
await copyFile(resolve(worker, 'host.json'), resolve(output, 'host.json'));
const { dependencies } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
await writeFile(resolve(output, 'package.json'), JSON.stringify({
  name: 'mkety-shared-job-functions',
  private: true,
  version: '0.0.0',
  main: 'index.js',
  engines: { node: '22.x' },
  dependencies: {
    '@azure/functions': dependencies['@azure/functions'],
    '@azure/identity': dependencies['@azure/identity'],
  },
}, null, 2) + '\n');
