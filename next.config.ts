import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

export default function nextConfig(phase: string): NextConfig {
  const isStaticExport = process.env.STATIC_EXPORT === 'true';

  return {
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? 'node_modules/.cache/next-dev' : '.next',
    reactStrictMode: true,
    productionBrowserSourceMaps: false,
    outputFileTracingExcludes: {
      '*': ['./public/models/**', './public/draco/**', './public/assets/**', './hal/**'],
    },
    experimental: {
      webpackMemoryOptimizations: true,
      webpackBuildWorker: true,
    },
    eslint: {
      ignoreDuringBuilds: true,
    },
    typescript: {
      ignoreBuildErrors: false,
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
    transpilePackages: ['motion'],
    webpack: (config, { dev }) => {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      if (dev) {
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
