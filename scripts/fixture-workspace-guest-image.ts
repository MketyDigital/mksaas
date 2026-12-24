import { writeFile } from 'node:fs/promises';

import { createBuilderRevision } from '../src/features/projects/workspaces/ai/builder-revision';
import { exportBuilderZip } from '../src/features/projects/workspaces/ai/builder-export';

async function main() {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3) throw new Error('A local fixture output path is required.');
  const revision = await createBuilderRevision([
    { path: 'index.html', content: '<!doctype html><html><body>CI fixture</body></html>' },
    { path: 'assets/test.js', content: 'globalThis.fixture = true;' },
  ]);
  await writeFile(path, await exportBuilderZip(revision, revision.sha256), { mode: 0o600 });
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
