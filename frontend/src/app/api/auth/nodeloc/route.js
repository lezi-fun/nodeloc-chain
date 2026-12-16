import crypto from 'node:crypto';
import { authorizeURL, oauthConfig, STATE_COOKIE, cookieAttrs } from '../../../../server/admin-auth';
import { INTENT_COOKIE, sealCookie } from '../../../../server/claim';

export const dynamic = 'force-dynamic';
export function GET(req) {
  if (!oauthConfig().clientId)
    return Response.json({ error: 'NodeLoc OAuth not configured' }, { status: 503 });
  const state = crypto.randomBytes(16).toString('hex');
  const cookies = [`${STATE_COOKIE}=${state}; Max-Age=600; ${cookieAttrs}`];
  // ?claim=0x… 表示自助认领意图：绑定认领钱包，回调验论坛用户名后签 voucher。
  const claimant = new URL(req.url).searchParams.get('claim');
  if (claimant) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(claimant))
      return Response.json({ error: 'invalid claimant' }, { status: 400 });
    const intent = sealCookie({ intent: 'claim', claimant: claimant.toLowerCase() });
    if (!intent) return Response.json({ error: 'not configured' }, { status: 503 });
    cookies.push(`${INTENT_COOKIE}=${intent}; Max-Age=600; ${cookieAttrs}`);
  }
  return new Response(null, {
    status: 302,
    headers: [['Location', authorizeURL(state)], ...cookies.map((c) => ['Set-Cookie', c])],
  });
}
