import {
  exchangeCode,
  cookieValue,
  STATE_COOKIE,
  cookieAttrs,
} from '../../../../../server/oauth';
import {
  INTENT_COOKIE,
  VOUCHER_COOKIE,
  openCookie,
  sealCookie,
  issueVoucher,
  rateLimited,
} from '../../../../../server/claim';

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
  const clearIntent = `${INTENT_COOKIE}=; Max-Age=0; ${cookieAttrs}`;
  const intent = openCookie(cookieValue(req, INTENT_COOKIE));
  const fail = (err) => back({ claim_error: err }, [clearState, clearIntent]);
  if (!url.searchParams.get('state') || url.searchParams.get('state') !== cookieValue(req, STATE_COOKIE))
    return fail('invalid_state');
  const code = url.searchParams.get('code');
  if (!code) return fail('no_code');
  let username;
  try {
    username = await exchangeCode(code);
  } catch {
    return fail('exchange_failed');
  }
  // 自助认领：OAuth 用户名即 label，签发绑定认领钱包的 voucher。
  if (intent?.intent === 'claim') {
    const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || 'unknown';
    if (rateLimited('claim:' + ip) || rateLimited('claim-user:' + String(username).toLowerCase()))
      return fail('rate_limited');
    let voucher;
    try {
      voucher = await issueVoucher({ username, claimant: intent.claimant });
    } catch {
      return fail('issue_failed');
    }
    if (voucher.error) return fail(voucher.error);
    const sealed = sealCookie({ voucher }, process.env, 3600e3);
    if (!sealed) return fail('not_configured');
    return back({ name: voucher.label + '.nodeloc', claim: '1' }, [
      clearState,
      clearIntent,
      `${VOUCHER_COOKIE}=${sealed}; Max-Age=3600; ${cookieAttrs}`,
    ]);
  }
  return fail('invalid_intent');
}
