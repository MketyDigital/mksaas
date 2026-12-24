import { build } from 'esbuild';

await build({
  entryPoints: ['workers/workspace-sandbox-image/entry.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: 'workers/workspace-sandbox-image/dist/runner.mjs',
  sourcemap: false,
  legalComments: 'eof',
});
