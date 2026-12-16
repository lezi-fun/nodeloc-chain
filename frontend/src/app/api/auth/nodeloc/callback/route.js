import {
  exchangeCode,
  createSession,
  isAdminUsername,
  cookieValue,
  SESSION_COOKIE,
  STATE_COOKIE,
  cookieAttrs,
} from '../../../../../server/admin-auth';

export const dynamic = 'force-dynamic';
function back(params, cookies = []) {
  return new Response(null, {
    status: 302,
    headers: [
      ['Location', 'https://nloc.cc/names?' + new URLSearchParams(params)],
      ...cookies.map((c) => ['Set-Cookie', c]),
    ],
  });
}
export async function GET(req) {
  const url = new URL(req.url);
  const clearState = `${STATE_COOKIE}=; Max-Age=0; ${cookieAttrs}`;
  if (!url.searchParams.get('state') || url.searchParams.get('state') !== cookieValue(req, STATE_COOKIE))
    return back({ admin_error: 'invalid_state' }, [clearState]);
  const code = url.searchParams.get('code');
  if (!code) return back({ admin_error: 'no_code' }, [clearState]);
  let username;
  try {
    username = await exchangeCode(code);
  } catch {
    return back({ admin_error: 'exchange_failed' }, [clearState]);
  }
  // 回调绑定：只有白名单用户名授予管理员会话，其余拒绝。
  if (!isAdminUsername(username)) return back({ admin_error: 'not_admin' }, [clearState]);
  const session = createSession(username);
  if (!session) return back({ admin_error: 'not_configured' }, [clearState]);
  return back({ admin: '1' }, [
    clearState,
    `${SESSION_COOKIE}=${session}; Max-Age=${7 * 86400}; ${cookieAttrs}`,
  ]);
}
