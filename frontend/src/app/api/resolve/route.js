import { resolveWallet } from '../../../server/resolve';

export const dynamic = 'force-dynamic';

// GET /api/resolve?name=alice.loc
// -> { name, address, boundAddress, holder, source: 'bound' | 'holder' }
export async function GET(req) {
  const name = new URL(req.url).searchParams.get('name');
  try {
    const result = await resolveWallet(name);
    const status = result.error === 'invalid_name' ? 400 : result.error ? 404 : 200;
    return Response.json(result, {
      status,
      headers: { 'Cache-Control': 'public, max-age=15', 'Access-Control-Allow-Origin': '*' },
    });
  } catch {
    return Response.json(
      { error: 'rpc_unavailable' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
