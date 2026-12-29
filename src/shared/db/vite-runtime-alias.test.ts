/** @jest-environment node */

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const VITE_CONFIG_PATH = path.resolve(process.cwd(), 'vite.config.ts');
const NEXT_CONFIG_PATH = path.resolve(process.cwd(), 'next.config.mjs');
const WRANGLER_CONFIG_PATH = path.resolve(process.cwd(), 'wrangler.jsonc');
const DB_INDEX_PATH = path.resolve(process.cwd(), 'src/shared/db/index.ts');
const DB_CLOUDFLARE_PATH = path.resolve(process.cwd(), 'src/shared/db/cloudflare.ts');
const DB_REQUEST_PATH = path.resolve(process.cwd(), 'src/shared/db/request.ts');
const PUBLIC_AI_REQUEST_DB_PATH = path.resolve(
  process.cwd(),
  'src/features/public-assistant/server/request-database.ts',
);
const NODE_DB_PATH = path.resolve(process.cwd(), 'src/shared/db/node.ts');
const PUBLIC_CHROME_PATH = path.resolve(
  process.cwd(),
  'src/features/platform-content/server/public-chrome.ts',
);
const PUBLIC_PAGE_QUERY_PATH = path.resolve(
  process.cwd(),
  'src/features/platform-content/server/public-page-query.ts',
);
const RUNTIME_CONNECTION_ID = '@/shared/db/runtime-connection';

describe('Cloudflare Worker database build wiring', () => {
  it('aliases the runtime database connection module to the Cloudflare adapter', async () => {
    const config = await readFile(VITE_CONFIG_PATH, 'utf8');

    expect(config).toContain("'@/shared/db/runtime-connection'");
    expect(config).toContain('runtime-connection.cloudflare.ts');
  });

  it('resolves the runtime database module to the Cloudflare adapter before generic tsconfig aliases', async () => {
    const script = `
      import { resolveConfig } from 'vite';
      (async () => {
        const id = ${JSON.stringify(RUNTIME_CONNECTION_ID)};
        const config = await resolveConfig(
          { configFile: ${JSON.stringify(VITE_CONFIG_PATH)}, logLevel: 'silent' },
          'build',
        );
        const matches = (find, value) => {
          if (find instanceof RegExp) {
            find.lastIndex = 0;
            return find.test(value);
          }
          return value === find || value.startsWith(find + '/');
        };
        const firstMatch = config.resolve.alias.find((alias) => matches(alias.find, id));
        process.stdout.write(firstMatch?.replacement ?? '');
      })().catch((error) => {
        console.error(error);
        process.exit(1);
      });
    `;
    const { stdout } = await execFileAsync(process.execPath, ['--import', 'tsx', '-e', script], {
      cwd: process.cwd(),
      env: process.env,
      maxBuffer: 1024 * 1024,
    });

    expect(stdout.trim().replaceAll('\\\\', '/')).toMatch(
      /\/src\/shared\/db\/runtime-connection\.cloudflare\.ts$/,
    );
  });

  it('intercepts the runtime database module in a pre-resolution Vite resolveId hook', async () => {
    const script = `
      import { resolveConfig } from 'vite';
      (async () => {
        const id = ${JSON.stringify(RUNTIME_CONNECTION_ID)};
        const config = await resolveConfig(
          { configFile: ${JSON.stringify(VITE_CONFIG_PATH)}, logLevel: 'silent' },
          'build',
        );
        const plugin = config.plugins.find(
          (candidate) => candidate.name === 'mkety-runtime-connection-alias-precedence',
        );
        const handler = plugin?.resolveId;
        const hook = typeof handler === 'function' ? handler : handler?.handler;
        const result = typeof hook === 'function'
          ? await hook.call({} , id, undefined, {})
          : null;
        const resolvedId = typeof result === 'string' ? result : result?.id ?? '';
        process.stdout.write(JSON.stringify({
          enforce: plugin?.enforce ?? null,
          resolvedId,
        }));
      })().catch((error) => {
        console.error(error);
        process.exit(1);
      });
    `;
    const { stdout } = await execFileAsync(process.execPath, ['--import', 'tsx', '-e', script], {
      cwd: process.cwd(),
      env: process.env,
      maxBuffer: 1024 * 1024,
    });
    const result = JSON.parse(stdout.trim()) as {
      enforce: string | null;
      resolvedId: string;
    };

    expect(result.enforce).toBe('pre');
    expect(result.resolvedId.replaceAll('\\\\', '/')).toMatch(
      /\/src\/shared\/db\/runtime-connection\.cloudflare\.ts$/,
    );
  });

  it('redirects Vinext absolute Node resolver paths to the Cloudflare adapter', async () => {
    const absoluteNodeResolver = path.resolve(
      process.cwd(),
      'src/shared/db/runtime-connection.ts',
    );
    const script = `
      import { resolveConfig } from 'vite';
      (async () => {
        const source = ${JSON.stringify(absoluteNodeResolver)};
        const config = await resolveConfig(
          { configFile: ${JSON.stringify(VITE_CONFIG_PATH)}, logLevel: 'silent' },
          'build',
        );
        const plugin = config.plugins.find(
          (candidate) => candidate.name === 'mkety-runtime-connection-alias-precedence',
        );
        const handler = plugin?.resolveId;
        const hook = typeof handler === 'function' ? handler : handler?.handler;
        const result = typeof hook === 'function'
          ? await hook.call({}, source, undefined, {})
          : null;
        const resolvedId = typeof result === 'string' ? result : result?.id ?? '';
        process.stdout.write(resolvedId);
      })().catch((error) => {
        console.error(error);
        process.exit(1);
      });
    `;
    const { stdout } = await execFileAsync(process.execPath, ['--import', 'tsx', '-e', script], {
      cwd: process.cwd(),
      env: process.env,
      maxBuffer: 1024 * 1024,
    });

    expect(stdout.trim().replaceAll('\\\\', '/')).toMatch(
      /\/src\/shared\/db\/runtime-connection\.cloudflare\.ts$/,
    );
  });

  it('exposes the exact Cloudflare resolver through Next webpack alias capture used by Vinext', async () => {
    const script = `
      import { pathToFileURL } from 'node:url';
      const module = await import(pathToFileURL(${JSON.stringify(NEXT_CONFIG_PATH)}).href);
      const config = module.default;
      const initial = { context: process.cwd(), resolve: { alias: {} } };
      const resolved = typeof config.webpack === 'function'
        ? config.webpack(initial, {
            dev: false,
            dir: process.cwd(),
            isServer: true,
            nextRuntime: 'nodejs',
          })
        : initial;
      process.stdout.write(String(resolved?.resolve?.alias?.[${JSON.stringify(RUNTIME_CONNECTION_ID)}] ?? ''));
    `;
    const { stdout } = await execFileAsync(
      'node',
      ['--input-type=module', '--eval', script],
      {
        cwd: process.cwd(),
        env: process.env,
        maxBuffer: 1024 * 1024,
      },
    );

    expect(stdout.trim().replaceAll('\\\\', '/')).toMatch(
      /\/src\/shared\/db\/runtime-connection\.cloudflare\.ts$/,
    );
  });

  it('resolves shared Worker bindings to real bindings in the Worker build', async () => {
    const script = `
      import { resolveConfig } from 'vite';
      (async () => {
        const config = await resolveConfig(
          { configFile: ${JSON.stringify(VITE_CONFIG_PATH)}, logLevel: 'silent' },
          'build',
        );
        const plugin = config.plugins.find(
          (candidate) => candidate.name === 'mkety-runtime-connection-alias-precedence',
        );
        const handler = plugin?.resolveId;
        const hook = typeof handler === 'function' ? handler : handler?.handler;
        const resolved = await hook.call({}, '@/shared/runtime/worker-bindings', undefined, {});
        process.stdout.write(typeof resolved === 'string' ? resolved : resolved?.id ?? '');
      })().catch((error) => {
        console.error(error);
        process.exit(1);
      });
    `;
    const { stdout } = await execFileAsync(process.execPath, ['--import', 'tsx', '-e', script], {
      cwd: process.cwd(),
      env: process.env,
      maxBuffer: 1024 * 1024,
    });
    expect(stdout.trim()).toContain('worker-bindings.cloudflare.ts');
  });

  it('leaves the native Next database resolver unaliased', async () => {
    const script = `
      import { pathToFileURL } from 'node:url';
      const { default: config } = await import(pathToFileURL(${JSON.stringify(NEXT_CONFIG_PATH)}).href);
      const initial = { context: process.cwd(), resolve: { alias: {} } };
      const resolved = config.webpack(initial, { dev: false, isServer: true, nextRuntime: 'nodejs' });
      process.stdout.write(String(resolved?.resolve?.alias?.["@/shared/db/runtime-connection"] ?? ''));
    `;
    const { stdout } = await execFileAsync('node', ['--input-type=module', '--eval', script], {
      cwd: process.cwd(),
      env: { ...process.env, MKETY_BUILD_TARGET: 'node' },
      maxBuffer: 1024 * 1024,
    });
    expect(stdout.trim()).toBe('');
  });

  it('routes Worker database gateways directly through the Cloudflare adapter', async () => {
    const [dbIndex, cloudflareDatabase, requestDatabase, publicAIRequestDatabase, nodeDatabase] =
      await Promise.all([
        readFile(DB_INDEX_PATH, 'utf8'),
        readFile(DB_CLOUDFLARE_PATH, 'utf8'),
        readFile(DB_REQUEST_PATH, 'utf8'),
        readFile(PUBLIC_AI_REQUEST_DB_PATH, 'utf8'),
        readFile(NODE_DB_PATH, 'utf8'),
      ]);

    expect(dbIndex).toContain("from '@/shared/db/runtime-connection'");
    expect(dbIndex).not.toContain('runtime-connection.cloudflare');
    expect(cloudflareDatabase).toContain("from './runtime-connection.cloudflare'");
    expect(requestDatabase).toContain("from '@/shared/db/runtime-connection.cloudflare'");
    expect(publicAIRequestDatabase).toContain("from '@/shared/db/request'");
    expect(publicAIRequestDatabase).toContain('return withRequestDatabase(work)');
    expect(requestDatabase).not.toContain("from '@/shared/db/runtime-connection'");
    expect(publicAIRequestDatabase).not.toContain("from '@/shared/db/runtime-connection");
    expect(nodeDatabase).toContain("from './runtime-connection'");
    expect(nodeDatabase).not.toContain('runtime-connection.cloudflare');
  });

  it('keeps public route loaders on the explicit Cloudflare database', async () => {
    const [publicChrome, publicPageQuery] = await Promise.all([
      readFile(PUBLIC_CHROME_PATH, 'utf8'),
      readFile(PUBLIC_PAGE_QUERY_PATH, 'utf8'),
    ]);

    expect(publicChrome).toContain("from '@/shared/db/cloudflare'");
    expect(publicPageQuery).toContain("from '@/shared/db/cloudflare'");
    expect(publicChrome).not.toContain("from '@/shared/db'");
    expect(publicPageQuery).not.toContain("from '@/shared/db'");
  });

  it('allows Vinext Worker fetches to public Workers on the same Cloudflare zone', async () => {
    const config = JSON.parse(await readFile(WRANGLER_CONFIG_PATH, 'utf8')) as {
      compatibility_flags?: string[];
    };

    expect(config.compatibility_flags).toEqual(
      expect.arrayContaining(['nodejs_compat', 'global_fetch_strictly_public']),
    );
  });
});
