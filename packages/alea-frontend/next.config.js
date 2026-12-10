//@ts-check

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { composePlugins, withNx } = require('@nx/next');
const { withSentryConfig } = require('@sentry/nextjs');

const LOCALES = ['en', 'de'];

/**
 * @type {import('@nx/next/plugins/with-nx').WithNxOptions}
 **/
const nextConfig = {
  nx: {
    // Set this to true if you would like to use SVGR
    // See: https://github.com/gregberge/svgr
    svgr: false,
  },
  i18n: {
    locales: LOCALES,
    defaultLocale: 'en',
  },
  modularizeImports: {
    // https://github.com/vercel/next.js/issues/46756
    '@mui/material': {
      transform: '@mui/material/{{member}}',
    },
    '@mui/icons-material': {
      transform: '@mui/icons-material/{{member}}',
    },
  },
  webpack: (config, options) => {
    config.experiments = {
      ...config.experiments,
      asyncWebAssembly: true,
    };

    // Fix for markdown-it v14 module resolution
    // markdown-it v14 uses ES modules but Next.js SSR needs CommonJS
    if (!config.resolve) {
      config.resolve = {};
    }
    if (!config.resolve.alias) {
      config.resolve.alias = {};
    }
    config.resolve.alias['markdown-it'] = require.resolve('markdown-it/dist/index.cjs.js');

    return config;
  },
  serverExternalPackages: ['canvas', 'pdfjs-dist'],
  // Public API routes live in `pages/api/public/**` but are served under `/api-public/**`.
  // `/api-public/` does not start with `/api/`, so the reverse proxy can keep `/api/`
  // behind the auth gate while leaving `/api-public/` open.
  async rewrites() {
    const publicApi = (prefix) => ({
      source: `${prefix}/api-public/:path*`,
      destination: '/api/public/:path*',
      locale: false,
    });
    // Local development only: there is no traefik/oauth2-proxy, so `/oauth2/*` is served by the
    // fake implementation in `pages/api/public/oauth2/*`. On staging/prod traefik answers `/oauth2/*`
    // before the request reaches Next, so this rewrite is never hit (and the handlers 404 anyway).
    const localOauth2 = (prefix) => ({
      source: `${prefix}/oauth2/:path*`,
      destination: '/api/public/oauth2/:path*',
      locale: false,
    });
    // beforeFiles: must win over the dynamic `[institutionId]/...` pages, which would otherwise
    // swallow `/oauth2/<x>` and return a 404 page.
    return {
      beforeFiles: [localOauth2(''), ...LOCALES.map((l) => localOauth2(`/${l}`))],
      afterFiles: [publicApi(''), ...LOCALES.map((l) => publicApi(`/${l}`))],
      fallback: [],
    };
  },
  experimental: {
    middlewareClientMaxBodySize: 2 * 1024 * 1024 * 1024, // 2GB
  },
};

const withSentry = (config) =>
  withSentryConfig(config, {
    // For all available options, see:
    // https://github.com/getsentry/sentry-webpack-plugin#options

    // Suppresses source map uploading logs during build
    silent: true,
    org: 'alea-m4',
    project: 'alea-nextjs',
    //publicRuntimeConfig
    // For all available options, see:
    // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

    // Upload a larger set of source maps for prettier stack traces (increases build time)
    widenClientFileUpload: true,

    // Transpiles SDK to be compatible with IE11 (increases bundle size)
    // transpileClientSDK: true,

    // Routes browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers (increases server load)
    tunnelRoute: '/monitoring',

    // Hides source maps from generated client bundles
    hideSourceMaps: true,

    // Automatically tree-shake Sentry logger statements to reduce bundle size
    disableLogger: true,
  });

const plugins = [
  // Add more Next.js plugins to this list if needed.
  withNx,
  withSentry,
];

module.exports = composePlugins(...plugins)(nextConfig);

