import createNextIntlPlugin from 'next-intl/plugin';
import { fileURLToPath } from 'node:url';


const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
const runtimeConnectionCloudflarePath = fileURLToPath(
  new URL('./src/shared/db/runtime-connection.cloudflare.ts', import.meta.url),
);

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Only the dedicated native OCI build uses standalone tracing. Existing
  // Next/Vinext build and production Worker deployment behavior is unchanged.
  ...(process.env.MKETY_BUILD_TARGET === 'node' && process.env.MKETY_OCI_BUILD === 'true' ? { output: 'standalone' } : {}),
  experimental: {
    serverActions: { bodySizeLimit: '2mb' },
  },
  // Exclude pdf-parse from bundling to avoid issues with worker threads
  serverExternalPackages: ['pdf-parse'],
  webpack(config) {
    // Vinext captures this alias for the Worker build; native Next uses the Node resolver.
    if (process.env.MKETY_BUILD_TARGET === 'node') return config;
    config.resolve.alias = {
      ...config.resolve.alias,
      '@/shared/db/runtime-connection': runtimeConnectionCloudflarePath,
    };
    return config;
  },
};

export default withNextIntl(nextConfig);
