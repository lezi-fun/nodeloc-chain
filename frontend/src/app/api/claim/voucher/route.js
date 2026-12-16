import { cookieValue, cookieAttrs } from '../../../../server/admin-auth';
import { VOUCHER_COOKIE, openCookie } from '../../../../server/claim';

export const dynamic = 'force-dynamic';
export function GET(req) {
  const data = openCookie(cookieValue(req, VOUCHER_COOKIE));
  if (!data?.voucher) return Response.json({ error: 'no voucher' }, { status: 404 });
  return Response.json(data.voucher, { headers: { 'Cache-Control': 'no-store' } });
}
export function DELETE() {
  return new Response(null, {
    status: 204,
    headers: { 'Set-Cookie': `${VOUCHER_COOKIE}=; Max-Age=0; ${cookieAttrs}` },
  });
}
