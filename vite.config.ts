
import { cloudflare } from '@cloudflare/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import { imagesOptimizer } from '@vinext/cloudflare/images/images-optimizer';
import vinext from 'vinext';
import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';

const runtimeConnectionNodePath = fileURLToPath(
  new URL('./src/shared/db/runtime-connection.ts', import.meta.url)
);

const runtimeConnectionAlias = {
  find: '@/shared/db/runtime-connection',
  replacement: fileURLToPath(
    new URL('./src/shared/db/runtime-connection.cloudflare.ts', import.meta.url)
  ),
};

const runtimeBindingsNodePath = fileURLToPath(
  new URL('./src/shared/runtime/worker-bindings.ts', import.meta.url)
);

const runtimeBindingsAlias = {
  find: '@/shared/runtime/worker-bindings',
  replacement: fileURLToPath(
    new URL('./src/shared/runtime/worker-bindings.cloudflare.ts', import.meta.url)
  ),
};

const runtimeAliases = [runtimeConnectionAlias, runtimeBindingsAlias];

function prioritizeRuntimeConnectionAlias(): Plugin {
  return {
    name: 'mkety-runtime-connection-alias-precedence',
    enforce: 'pre',
    resolveId(source) {
      const sourceWithoutQuery = source.split(/[?#]/, 1)[0];

      if (
        source === runtimeConnectionAlias.find ||
        sourceWithoutQuery === runtimeConnectionNodePath
      ) {
        return runtimeConnectionAlias.replacement;
      }

      if (
        source === runtimeBindingsAlias.find ||
        sourceWithoutQuery === runtimeBindingsNodePath
      ) {
        return runtimeBindingsAlias.replacement;
      }

      return null;
    },
    configResolved(config) {
      const aliases = config.resolve.alias;
      for (const runtimeAlias of runtimeAliases) {
        const existingIndex = aliases.findIndex(
          (alias) => alias.find === runtimeAlias.find
        );
        if (existingIndex >= 0) aliases.splice(existingIndex, 1);
      }

      aliases.unshift(...runtimeAliases);
    },
  };
}

export default defineConfig({
  resolve: {
    alias: {
      [runtimeConnectionAlias.find]: runtimeConnectionAlias.replacement,
      [runtimeBindingsAlias.find]: runtimeBindingsAlias.replacement,
    },
  },
  plugins: [
    tailwindcss(),
    vinext({
      images: { optimizer: imagesOptimizer() },
    }),
    prioritizeRuntimeConnectionAlias(),
    cloudflare({
      viteEnvironment: {
        name: 'rsc',
        childEnvironments: ['ssr'],
      },
    }),
  ],
});
