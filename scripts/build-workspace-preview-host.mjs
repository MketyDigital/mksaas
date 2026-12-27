import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await build({
  absWorkingDir: root,
  entryPoints: [resolve(root, 'workers/workspace-preview/src/index.ts')],
  outfile: resolve(root, 'dist/workspace-preview/index.cjs'),
  bundle: true, platform: 'node', target: 'node22', format: 'cjs',
  alias: { '@/shared/runtime/worker-bindings': resolve(root, 'workers/shared-jobs/src/worker-bindings.ts') },
});
