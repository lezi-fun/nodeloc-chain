// NodeLoc OAuth：仅用于 .nodeloc 自助认领时验证论坛用户名。
export const STATE_COOKIE = 'nloc_oauth_state';
export const REDIRECT_URI = 'https://nloc.cc/api/auth/nodeloc/callback';
const AUTH_URL = 'https://www.nodeloc.com/oauth-provider/authorize';
const TOKEN_URL = 'https://www.nodeloc.com/oauth-provider/token';
const USERINFO_URL = 'https://www.nodeloc.com/oauth-provider/userinfo';

export function oauthConfig(env = process.env) {
  return {
    clientId: env.NODELOC_CLIENT_ID || '',
    clientSecret: env.NODELOC_CLIENT_SECRET || '',
  };
}
export function authorizeURL(state, env = process.env) {
  const { clientId } = oauthConfig(env);
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid profile email',
    state,
  });
  return AUTH_URL + '?' + q;
}
export async function exchangeCode(code, env = process.env, fetchFn = fetch) {
  const { clientId, clientSecret } = oauthConfig(env);
  const resp = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });
  if (!resp.ok) throw Error('token exchange failed: ' + resp.status);
  const token = await resp.json();
  if (!token.access_token) throw Error('token exchange: no access_token');
  const info = await fetchFn(USERINFO_URL, {
    headers: { Authorization: 'Bearer ' + token.access_token },
  });
  if (!info.ok) throw Error('userinfo failed: ' + info.status);
  const user = await info.json();
  return user.preferred_username || user.name || '';
}
export function cookieValue(req, name) {
  const raw = req.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}
export const cookieAttrs = 'Path=/; HttpOnly; Secure; SameSite=Lax';
