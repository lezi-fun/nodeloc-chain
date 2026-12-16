import crypto from 'node:crypto';

// NodeLoc OAuth 管理员绑定：回调时按白名单用户名授予管理员会话。
// 会话 cookie 用 client secret 派生密钥 HMAC 签名，两台源站同密钥即可互认。
export const SESSION_COOKIE = 'nloc_admin_session';
export const STATE_COOKIE = 'nloc_oauth_state';
export const REDIRECT_URI = 'https://nloc.cc/api/auth/nodeloc/callback';
const AUTH_URL = 'https://www.nodeloc.com/oauth-provider/authorize';
const TOKEN_URL = 'https://www.nodeloc.com/oauth-provider/token';
const USERINFO_URL = 'https://www.nodeloc.com/oauth-provider/userinfo';

export function oauthConfig(env = process.env) {
  return {
    clientId: env.NODELOC_CLIENT_ID || '',
    clientSecret: env.NODELOC_CLIENT_SECRET || '',
    admins: (env.NODELOC_ADMIN_USERNAMES || 'lezi-fun')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  };
}
export function isAdminUsername(username, env = process.env) {
  return !!username && oauthConfig(env).admins.includes(String(username).toLowerCase());
}
function signingKey(env = process.env) {
  const { clientSecret } = oauthConfig(env);
  if (!clientSecret) return null;
  return crypto.createHmac('sha256', clientSecret).update('nloc-admin-session-v1').digest();
}
export function createSession(username, env = process.env, now = Date.now()) {
  const key = signingKey(env);
  if (!key || !isAdminUsername(username, env)) return null;
  const payload = Buffer.from(
    JSON.stringify({ u: String(username), admin: true, exp: now + 7 * 86400e3 }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  return payload + '.' + sig;
}
export function verifySession(value, env = process.env, now = Date.now()) {
  const key = signingKey(env);
  if (!key || !value) return null;
  const [payload, sig] = String(value).split('.');
  if (!payload || !sig) return null;
  const expect = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  const a = Buffer.from(sig),
    b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.admin || data.exp < now || !isAdminUsername(data.u, env)) return null;
    return { username: data.u, admin: true };
  } catch {
    return null;
  }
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
