import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

import { DEFAULT_SANDBOX_LIMITS, MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES, WORKSPACE_PRIVATE_PREVIEW_PORT } from './contracts';
import { parseWorkspaceSourceArchive } from './workspace-archive';
import { assertLockedPythonRequirements, assertRegistryPackageLock } from './workspace-package-lock';

const manifestName = 'restored-files.json';
const mime: Record<string, string> = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml', ts: 'text/plain; charset=utf-8', tsx: 'text/plain; charset=utf-8', jsx: 'text/plain; charset=utf-8',
};
const safePath = /^[A-Za-z0-9_-][A-Za-z0-9._/-]{0,179}$/;

function validPath(path: string) {
  return safePath.test(path) && path.split('/').every((part) =>
    /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part) && !part.endsWith('.') &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) && Boolean(mime[path.split('.').at(-1)?.toLowerCase() ?? '']);
}

function safeChild(root: string, path: string) {
  if (!validPath(path)) throw new Error('Invalid restored source path.');
  const file = resolve(root, path);
  if (!file.startsWith(resolve(root) + sep)) throw new Error('Invalid restored source path.');
  return file;
}

/** Guest-side restore repeats canonical archive validation before writing any
 * customer file. The image must be fresh and the runner root-owned/read-only.
 */
export async function restoreWorkspaceGuest(root: string) {
  const archivePath = join(root, 'source.zip');
  const info = await stat(archivePath);
  if (!info.isFile() || info.size < 22 || info.size > MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES) {
    throw new Error('Guest source archive unavailable.');
  }
  const archive = new Uint8Array(await readFile(archivePath));
  const files = parseWorkspaceSourceArchive(archive, DEFAULT_SANDBOX_LIMITS);
  const source = join(root, 'source');
  // Never merge into a dirty or previously executed directory.
  await mkdir(source, { mode: 0o700 });
  for (const { path, content } of files) {
    const file = safeChild(source, path);
    await mkdir(resolve(file, '..'), { recursive: true, mode: 0o700 });
    await writeFile(file, content, { flag: 'wx', mode: 0o600 });
  }
  await writeFile(join(root, manifestName), JSON.stringify(files.map(({ path }) => path)), { flag: 'wx', mode: 0o600 });
  return files.length;
}

async function readManifest(root: string): Promise<string[]> {
  const file = join(root, manifestName);
  if ((await stat(file)).size > 10_000) throw new Error('Guest manifest invalid.');
  const paths: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 40 ||
      paths.some((path) => typeof path !== 'string' || !validPath(path)) ||
      new Set(paths.map((path: string) => path.toLowerCase())).size !== paths.length ||
      !paths.includes('index.html')) throw new Error('Guest manifest invalid.');
  return paths as string[];
}

async function verifiedFile(root: string, path: string) {
  const source = join(root, 'source');
  const file = safeChild(source, path);
  const actual = await realpath(file);
  if (!actual.startsWith(await realpath(source) + sep) || actual !== file) throw new Error('Guest source path changed.');
  const info = await stat(file);
  if (!info.isFile() || info.size > 256_000) throw new Error('Guest source file unavailable.');
  return file;
}

async function projectScripts(root: string, paths: string[]) {
  if (!paths.includes('package.json')) return null;
  const raw: unknown = JSON.parse(await readFile(await verifiedFile(root, 'package.json'), 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid package manifest.');
  if (!('scripts' in raw)) return null;
  if (!raw.scripts || typeof raw.scripts !== 'object' || Array.isArray(raw.scripts)) throw new Error('Invalid package scripts.');
  return raw.scripts as Record<string, unknown>;
}

async function runProcess(command: string, args: string[], root: string, timeoutMs: number, install = false): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    PATH: '/workspace/.venv/bin:/usr/local/bin:/usr/bin:/bin', HOME: '/workspace', LANG: 'C.UTF-8',
    TMPDIR: '/tmp', PORT: String(WORKSPACE_PRIVATE_PREVIEW_PORT), HOST: '127.0.0.1',
    NODE_ENV: 'production',
    npm_config_offline: install ? 'false' : 'true', npm_config_ignore_scripts: 'true',
    npm_config_audit: 'false', npm_config_fund: 'false',
  };
  return new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: join(root, 'source'), env, stdio: ['ignore', 'inherit', 'inherit'], shell: false });
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000);
    }, timeoutMs);
    function clear() { clearTimeout(timer); if (killTimer) clearTimeout(killTimer); }
    child.once('error', (error) => { clear(); reject(error); });
    child.once('exit', (code) => {
      clear();
      if (code === 0 && !timedOut) resolvePromise();
      else reject(new Error('Guest task did not exit successfully.'));
    });
  });
}

/** Read-only static server for builder projects without package preview scripts.
 * No directory browsing, proxy, public listener, upload or arbitrary filesystem.
 */
export async function createGuestStaticServer(root: string): Promise<Server> {
  const paths = new Set(await readManifest(root));
  return createServer({ maxHeaderSize: 16_384, requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
    void (async () => {
      const method = request.method;
      const raw = request.url ?? '';
      if ((method !== 'GET' && method !== 'HEAD') || raw.length > 2048 || raw.includes('?') ||
          raw.includes('#') || !raw.startsWith('/') || raw.startsWith('//')) {
        response.writeHead(404).end(); return;
      }
      const path = raw === '/' ? 'index.html' : raw.slice(1);
      if (!paths.has(path) || !validPath(path)) { response.writeHead(404).end(); return; }
      const bytes = await readFile(await verifiedFile(root, path));
      if (bytes.byteLength > 256_000) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'Content-Type': mime[path.split('.').at(-1)!.toLowerCase()],
        'Content-Length': bytes.byteLength, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      response.end(method === 'HEAD' ? undefined : bytes);
    })().catch(() => { if (!response.headersSent) response.writeHead(404); response.end(); });
  });
}

async function listen(server: Server, port: number) {
  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolvePromise);
  });
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
}

/** CLI passes the fixed guest root; the root argument permits synthetic local
 * fixture tests without executing any customer's program on the platform.
 */
export async function runWorkspaceGuestTask(task: string, root = '/workspace') {
  if (task === 'restore') {
    const count = await restoreWorkspaceGuest(root);
    console.log('Restored ' + count + ' verified source files.');
    return;
  }
  if (task === 'install-locked') {
    const paths = await readManifest(root);
    if (paths.includes('package.json')) {
      const raw = JSON.parse(await readFile(await verifiedFile(root, 'package.json'), 'utf8'));
      if (raw.dependencies || raw.devDependencies || raw.optionalDependencies) {
        if (!paths.includes('package-lock.json')) throw new Error('A pinned package lock is required.');
        const lock = JSON.parse(await readFile(await verifiedFile(root, 'package-lock.json'), 'utf8'));
        assertRegistryPackageLock(lock);
        await runProcess('/usr/local/bin/npm', ['ci','--ignore-scripts','--no-audit','--no-fund','--include=dev',
          '--registry=https://registry.npmjs.org/','--fetch-retries=0','--fetch-timeout=30000'], root, 120_000, true);
        await runProcess('/usr/local/bin/npm', ['ls','--offline','--ignore-scripts','--all','--json'], root, 30_000);
      }
    }
    if (paths.includes('requirements.txt')) {
      const requirements = await readFile(await verifiedFile(root, 'requirements.txt'), 'utf8');
      assertLockedPythonRequirements(requirements);
      await runProcess('/usr/bin/python3',['-m','venv','/workspace/.venv'],root,20_000,true);
      await runProcess('/workspace/.venv/bin/python',['-m','pip','--isolated','install','--require-hashes','--only-binary=:all:',
        '--no-deps','--disable-pip-version-check','--retries','0','--timeout','15','--index-url','https://pypi.org/simple/',
        '-r','requirements.txt'],root,90_000,true);
      await runProcess('/workspace/.venv/bin/python',['-m','pip','--isolated','check'],root,30_000);
    }
    return;
  }
  if (!['run', 'build', 'test', 'preview'].includes(task)) throw new Error('Unknown guest task.');
  const paths = await readManifest(root);
  const scripts = await projectScripts(root, paths);
  const script = task === 'run' ? 'start' : task;
  if (scripts) {
    if (!Object.hasOwn(scripts, script) || typeof scripts[script] !== 'string' || !scripts[script]) {
      throw new Error('The requested package script is not defined.');
    }
    // Only the fixed task name is passed to npm. No dependency install, pre/post
    // hook or platform environment injection. Code runs only inside the guest.
    await runProcess('/usr/local/bin/npm', ['--offline', '--ignore-scripts', 'run', script], root, task === 'preview' ? 120_000 : 90_000);
    return;
  }
  if (task === 'build') {
    const target = join(root, 'build');
    await mkdir(target, { mode: 0o700 });
    for (const path of paths) {
      const file = safeChild(target, path);
      await mkdir(resolve(file, '..'), { recursive: true, mode: 0o700 });
      await writeFile(file, await readFile(await verifiedFile(root, path)), { flag: 'wx', mode: 0o600 });
    }
    console.log('Static build copied ' + paths.length + ' verified files inside the sandbox.');
    return;
  }
  if (task === 'test') {
    for (const path of paths.filter((file) => file.toLowerCase().endsWith('.js'))) {
      await runProcess(process.execPath, ['--check', await verifiedFile(root, path)], root, 10_000);
    }
    console.log('Static entry and JavaScript syntax checks passed; no browser tests were run.');
    return;
  }
  const server = await createGuestStaticServer(root);
  if (task === 'preview') {
    await listen(server, WORKSPACE_PRIVATE_PREVIEW_PORT);
    try { await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 120_000)); }
    finally { await close(server); }
    return;
  }
  await listen(server, 0);
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Static server unavailable.');
    const response = await fetch('http://127.0.0.1:' + address.port + '/', {
      redirect: 'error', signal: AbortSignal.timeout(5_000),
    });
    const bytes = await response.arrayBuffer();
    if (!response.ok || !bytes.byteLength) throw new Error('Static entry unavailable.');
    console.log('Static HTTP entry returned ' + response.status + '; use preview to run browser code.');
  } finally { await close(server); }
}
