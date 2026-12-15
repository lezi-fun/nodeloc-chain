import constants from 'next/constants.js';

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  async rewrites() {
    return {
      beforeFiles: ['gateway', 'explorer', 'missing'].map((view) => ({
        source: '/((?!_next/|styles/|healthz$|icon\\.(?:png|svg)$|favicon\\.ico$).*)',
        has: [{ type: 'header', key: 'x-nodeloc-view', value: view }],
        destination: '/' + view,
      })),
      afterFiles: [
        { source: '/index.html', destination: '/' },
        { source: '/names.html', destination: '/names' },
        { source: '/add.html', destination: '/add' },
      ],
    };
  },
  async headers() {
    return [{ source: '/:path*', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }] }];
  },
};
export default async function nextConfig(phase) {
  if (phase === constants.PHASE_PRODUCTION_BUILD && process.env.NEXT_PUBLIC_DOMAIN_NFT_ADDRESS) {
    const { checkBuild } = await import('./scripts/verify-nft.js');
    await checkBuild();
  }
  return config;
}
