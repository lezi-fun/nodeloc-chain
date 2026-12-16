import {
  verifySession,
  cookieValue,
  SESSION_COOKIE,
  cookieAttrs,
} from '../../../../../server/admin-auth';

export const dynamic = 'force-dynamic';
export function GET(req) {
  const session = verifySession(cookieValue(req, SESSION_COOKIE));
  if (!session) return Response.json({ admin: false }, { status: 401 });
  return Response.json(session);
}
export function DELETE() {
  return new Response(null, {
    status: 204,
    headers: { 'Set-Cookie': `${SESSION_COOKIE}=; Max-Age=0; ${cookieAttrs}` },
  });
}
