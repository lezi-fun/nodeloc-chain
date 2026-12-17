import { NextResponse } from 'next/server';
export function proxy(req) {
  const host = req.headers.get('host')?.split(':')[0].toLowerCase().replace(/\.$/, '');
  const path = req.nextUrl.pathname;
  const role = process.env.SITE_ROLE;
  const explorer = role === 'explorer' || ['explorer.nloc.cc', 'browser.nloc.cc', 'explorer.localhost'].includes(host);
  const gateway =
    role === 'gateway' ||
    (!['app.nloc.cc', 'www.nloc.cc', 'explorer.nloc.cc', 'browser.nloc.cc', 'rpc.nloc.cc', 'rpc2.nloc.cc'].includes(host) &&
      /\.(nloc\.cc|localhost|loc|nodeloc|lezi\.chat)$/.test(host));
  let target = '';
  if (explorer) {
    if (path === '/') target = 'explorer';
    else if (
      !/^\/(explorer|blocks|txs|search|missing|block\/[^/]+|tx\/[^/]+|address\/[^/]+|api\/(status|overview))\/?$/.test(
        path,
      )
    )
      target = 'missing';
  } else if (gateway) target = 'gateway';
  // Only route to fixed internal paths. Discard any routing hints supplied by clients.
  const headers = new Headers(req.headers);
  headers.set('x-nodeloc-view', target);
  return NextResponse.next({ request: { headers } });
}
export const config = { matcher: '/((?!_next/|styles/|healthz$|icon\\.(?:png|svg)$|favicon\\.ico$).*)' };
