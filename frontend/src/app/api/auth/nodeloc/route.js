import crypto from 'node:crypto';
import { authorizeURL, oauthConfig, STATE_COOKIE, cookieAttrs } from '../../../../server/admin-auth';

export const dynamic = 'force-dynamic';
export function GET() {
  if (!oauthConfig().clientId)
    return Response.json({ error: 'NodeLoc OAuth not configured' }, { status: 503 });
  const state = crypto.randomBytes(16).toString('hex');
  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizeURL(state),
      'Set-Cookie': `${STATE_COOKIE}=${state}; Max-Age=600; ${cookieAttrs}`,
    },
  });
}
