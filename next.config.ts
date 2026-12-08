import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

export default function nextConfig(phase: string): NextConfig {
  const isStaticExport = process.env.STATIC_EXPORT === 'true';

  return {
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? 'node_modules/.cache/next-dev' : '.next',
    reactStrictMode: true,
    productionBrowserSourceMaps: false,
    outputFileTracingExcludes: {
      '*': [
        './public/models/**',
        './public/draco/**',
        './public/assets/**',
        './hal/**',
        './scripts/**',
        './.playwright-cli/**',
        './.aistudio/**',
        './node_modules/.cache/**',
        './node_modules/@img/**',
        './node_modules/sharp/**',
        './node_modules/typescript/**',
        './node_modules/eslint/**',
        './node_modules/eslint-config-next/**',
        './node_modules/@eslint/**',
        './node_modules/@swc/core*/**',
        './node_modules/@esbuild/**',
        './node_modules/three/**',
        './node_modules/firebase/**',
        './node_modules/@firebase/**',
        './node_modules/motion/**',
        './node_modules/framer-motion/**',
        './node_modules/lucide-react/**',
      ],
    },
    turbopack: {},
    experimental: {
      optimizePackageImports: ['lucide-react'],
    },
    eslint: {
      ignoreDuringBuilds: true,
    },
    typescript: {
      ignoreBuildErrors: true,
    },
    // Allow access to remote image placeholder and static export compatibility.
    images: {
      unoptimized: true,
      remotePatterns: [
        {
          protocol: 'https',
          hostname: 'picsum.photos',
          port: '',
          pathname: '/**', // This allows any path under the hostname
        },
      ],
    },
    output: isStaticExport ? 'export' : 'standalone',
    webpack: (config, { dev, isServer }) => {
      if (!isServer) {
        config.output = {
          ...(config.output ?? {}),
          chunkLoadTimeout: 180000,
        };
      }
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      if (dev) {
        config.devtool = false;
        if (process.env.DISABLE_HMR === 'true') {
          config.watchOptions = {
            ignored: /.*/,
          };
        } else {
          config.watchOptions = {
            ...(config.watchOptions ?? {}),
            ignored: ['**/node_modules/**', '**/.git/**', '**/.playwright-cli/**', '**/.aistudio/**'],
          };
        }
      }
      return config;
    },
  };
}
